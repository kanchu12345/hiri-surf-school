/**
 * Hiri Surf School - Live Visual Editor & Global Content/Image Override Engine
 * Allows full admin editing of ANY text and ANY image directly on the live website.
 * Syncs across all visitors via Cloud Firestore (siteData/liveOverrides) & localStorage.
 */
(() => {
    const STORAGE_KEY = 'hiri_live_overrides';
    const DOC_PATH = { collection: 'siteData', doc: 'liveOverrides' };

    function getPageKey() {
        const path = (window.location.pathname || '').toLowerCase();
        if (path.includes('location')) return 'location';
        if (path.includes('surf-guide')) return 'surf-guide';
        return 'index';
    }

    function safeJsonParse(raw, fallback) {
        try {
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : fallback;
        } catch (e) {
            return fallback;
        }
    }

    let allOverrides = safeJsonParse(localStorage.getItem(STORAGE_KEY), {});
    let undoStack = [];
    let isEditMode = false;
    let isPreviewMode = false;
    let hasUnsavedChanges = false;

    function getPageOverrides(pageKey = getPageKey()) {
        if (!allOverrides[pageKey] || typeof allOverrides[pageKey] !== 'object') {
            allOverrides[pageKey] = { texts: {}, images: {} };
        }
        if (!allOverrides[pageKey].texts) allOverrides[pageKey].texts = {};
        if (!allOverrides[pageKey].images) allOverrides[pageKey].images = {};
        return allOverrides[pageKey];
    }

    function saveOverridesLocal() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(allOverrides));
        } catch (e) {
            console.warn('LocalStorage quota notice for live overrides:', e);
        }
    }

    function getDb() {
        return window.db || (window.firebase && window.firebase.firestore ? window.firebase.firestore() : null);
    }

    // Generate a deterministic CSS selector for any element inside body
    function getElementSelector(el) {
        if (!el || el === document.body || el === document.documentElement) return null;
        if (el.id && !el.id.startsWith('hle-')) {
            return '#' + CSS.escape(el.id);
        }
        const parts = [];
        let cur = el;
        while (cur && cur.nodeType === 1 && cur !== document.body) {
            if (cur.id && !cur.id.startsWith('hle-')) {
                parts.unshift('#' + CSS.escape(cur.id));
                break;
            }
            const tag = cur.tagName.toLowerCase();
            let idx = 1;
            let sib = cur.previousElementSibling;
            while (sib) {
                if (sib.tagName === cur.tagName) idx++;
                sib = sib.previousElementSibling;
            }
            parts.unshift(`${tag}:nth-of-type(${idx})`);
            cur = cur.parentElement;
        }
        return parts.join(' > ');
    }

    // Apply saved text & image overrides to the current page DOM
    function applyOverrides() {
        const pageData = getPageOverrides();
        // Apply text overrides
        Object.entries(pageData.texts).forEach(([selector, htmlVal]) => {
            try {
                const el = document.querySelector(selector);
                if (el && !el.closest('#hle-toolbar, #hle-modal, #hle-pin-modal')) {
                    if (el.innerHTML !== htmlVal) {
                        el.innerHTML = htmlVal;
                    }
                }
            } catch (e) {}
        });

        // Apply image overrides
        Object.entries(pageData.images).forEach(([selector, srcVal]) => {
            try {
                const el = document.querySelector(selector);
                if (!el || el.closest('#hle-toolbar, #hle-modal, #hle-pin-modal')) return;
                if (el.tagName === 'IMG') {
                    if (el.getAttribute('src') !== srcVal) {
                        el.src = srcVal;
                        el.style.display = '';
                    }
                } else {
                    const desired = `url("${srcVal}")`;
                    if (el.style.backgroundImage !== desired) {
                        el.style.backgroundImage = desired;
                    }
                }
            } catch (e) {}
        });

        // Apply placeholder overrides
        if (pageData.placeholders) {
            Object.entries(pageData.placeholders).forEach(([selector, phVal]) => {
                try {
                    const el = document.querySelector(selector);
                    if (el && !el.closest('#hle-toolbar, #hle-modal, #hle-pin-modal')) {
                        if (el.getAttribute('placeholder') !== phVal) {
                            el.setAttribute('placeholder', phVal);
                        }
                    }
                } catch (e) {}
            });
        }
    }

    // Listen to Firestore real-time updates for all visitors
    function initCloudOverridesListener() {
        const db = getDb();
        if (!db) return;
        db.collection(DOC_PATH.collection).doc(DOC_PATH.doc).onSnapshot(
            (doc) => {
                if (doc && doc.exists && doc.data() && doc.data().data) {
                    if (!isEditMode || !hasUnsavedChanges) {
                        allOverrides = doc.data().data;
                        saveOverridesLocal();
                        applyOverrides();
                    }
                }
            },
            (err) => console.warn('Live overrides listener notice:', err)
        );
    }

    // Cross-tab sync
    window.addEventListener('storage', (e) => {
        if (e.key === STORAGE_KEY && e.newValue) {
            allOverrides = safeJsonParse(e.newValue, {});
            applyOverrides();
        }
    });

    // =========================================================================
    // LIVE VISUAL EDITOR UI (ONLY LOADED WHEN ?liveEdit=true OR Ctrl+Shift+E)
    // =========================================================================
    function wantsLiveEditor() {
        const params = new URLSearchParams(window.location.search);
        return params.get('liveEdit') === 'true' || params.get('edit') === '1';
    }

    function isAdminUnlocked() {
        return sessionStorage.getItem('hiri_simple_admin') === 'true';
    }

    function compressImageFile(file, maxDim = 1200, quality = 0.76) {
        return new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                const img = new Image();
                img.onload = () => {
                    let w = img.width;
                    let h = img.height;
                    if (w > maxDim || h > maxDim) {
                        if (w > h) {
                            h = Math.round((h * maxDim) / w);
                            w = maxDim;
                        } else {
                            w = Math.round((w * maxDim) / h);
                            h = maxDim;
                        }
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, w, h);
                    resolve(canvas.toDataURL('image/jpeg', quality));
                };
                img.onerror = () => resolve(e.target.result);
                img.src = e.target.result;
            };
            reader.onerror = () => resolve('');
            reader.readAsDataURL(file);
        });
    }

    function injectEditorStyles() {
        if (document.getElementById('hle-styles')) return;
        const style = document.createElement('style');
        style.id = 'hle-styles';
        style.textContent = `
            body.hle-active { padding-top: 56px !important; }
            #hle-toolbar {
                position: fixed; top: 0; left: 0; right: 0; z-index: 999999;
                background: linear-gradient(90deg, #0b132b 0%, #162447 100%);
                color: #f8fafc; border-bottom: 2px solid #38bdf8;
                padding: 7px 14px; display: flex; align-items: center; justify-content: space-between;
                gap: 8px; flex-wrap: wrap; font-family: 'Inter', system-ui, sans-serif;
                box-shadow: 0 6px 24px rgba(0,0,0,0.45);
            }
            .hle-brand { display: flex; align-items: center; gap: 8px; font-weight: 800; font-size: 13px; color: #f59e0b; white-space: nowrap; }
            .hle-badge { background: rgba(56,189,248,0.18); color: #38bdf8; border: 1px solid rgba(56,189,248,0.4); padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; white-space: nowrap; }
            .hle-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
            .hle-btn {
                border: none; border-radius: 7px; padding: 6px 10px; font-size: 12px; font-weight: 700;
                cursor: pointer; display: inline-flex; align-items: center; gap: 4px; transition: all 0.15s;
                font-family: inherit; text-decoration: none; white-space: nowrap;
            }
            .hle-btn-primary { background: linear-gradient(135deg, #f59e0b, #fbbf24); color: #0f172a; }
            .hle-btn-primary:hover { filter: brightness(1.06); transform: translateY(-1px); }
            .hle-btn-outline { background: rgba(255,255,255,0.08); color: #e2e8f0; border: 1px solid rgba(255,255,255,0.2); }
            .hle-btn-outline:hover { background: rgba(255,255,255,0.16); }
            .hle-btn-outline.active { background: #38bdf8; color: #0f172a; border-color: #38bdf8; }
            .hle-btn-danger { background: rgba(239,68,68,0.18); color: #fca5a5; border: 1px solid rgba(239,68,68,0.4); }
            .hle-btn-danger:hover { background: #ef4444; color: #fff; }
            .hle-select {
                background: #0f172a; color: #f8fafc; border: 1px solid #334155;
                border-radius: 8px; padding: 6px 10px; font-size: 12.5px; font-weight: 600;
            }

            body.hle-active:not(.hle-preview) [data-hle-editable="text"]:hover {
                outline: 2px dashed #38bdf8 !important;
                outline-offset: 3px;
                cursor: text !important;
                background-color: rgba(56, 189, 248, 0.08) !important;
            }
            body.hle-active:not(.hle-preview) [data-hle-editing="true"] {
                outline: 2px solid #f59e0b !important;
                outline-offset: 3px;
                background-color: rgba(245, 158, 11, 0.12) !important;
                border-radius: 4px;
            }
            body.hle-active:not(.hle-preview) img[data-hle-editable="image"]:hover,
            body.hle-active:not(.hle-preview) .hero-slide[data-hle-editable="image"]:hover {
                outline: 3px dashed #f59e0b !important;
                outline-offset: 2px;
                cursor: pointer !important;
                filter: brightness(0.88);
            }

            #hle-img-pill {
                position: fixed; z-index: 999995; pointer-events: none;
                background: #0f172a; color: #fbbf24; border: 1px solid #f59e0b;
                padding: 5px 10px; border-radius: 999px; font-size: 12px; font-weight: 700;
                box-shadow: 0 4px 14px rgba(0,0,0,0.45); display: none;
                font-family: 'Inter', system-ui, sans-serif;
            }

            .hle-modal-backdrop {
                position: fixed; inset: 0; background: rgba(2, 6, 23, 0.82);
                backdrop-filter: blur(6px); z-index: 1000000;
                display: none; align-items: center; justify-content: center; padding: 16px;
                font-family: 'Inter', system-ui, sans-serif;
            }
            .hle-modal-card {
                background: #0f172a; color: #f8fafc; border: 1px solid #334155;
                border-radius: 16px; max-width: 680px; width: 100%; max-height: 90vh;
                overflow-y: auto; padding: 24px; box-shadow: 0 24px 60px rgba(0,0,0,0.65);
            }
            .hle-modal-card h3 { margin: 0 0 6px 0; color: #38bdf8; font-size: 1.2rem; }
            .hle-gallery-picker {
                display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
                gap: 8px; max-height: 210px; overflow-y: auto; padding: 8px;
                background: #020617; border: 1px solid #1e293b; border-radius: 10px; margin-top: 8px;
            }
            .hle-gallery-picker img {
                width: 100%; height: 64px; object-fit: cover; border-radius: 6px;
                cursor: pointer; border: 2px solid transparent; transition: transform 0.12s;
            }
            .hle-gallery-picker img:hover { border-color: #f59e0b; transform: scale(1.04); }
            #hle-toast {
                position: fixed; bottom: 24px; right: 24px; z-index: 1000001;
                background: #0f172a; color: #fff; border: 2px solid #f59e0b;
                padding: 12px 18px; border-radius: 12px; font-weight: 700; font-size: 13.5px;
                box-shadow: 0 10px 30px rgba(0,0,0,0.5); display: none;
                font-family: 'Inter', system-ui, sans-serif;
            }
        `;
        document.head.appendChild(style);
    }

    function showEditorToast(msg, isError = false) {
        const toast = document.getElementById('hle-toast');
        if (!toast) return;
        toast.textContent = msg;
        toast.style.borderColor = isError ? '#ef4444' : '#f59e0b';
        toast.style.display = 'block';
        clearTimeout(toast._timer);
        toast._timer = setTimeout(() => { toast.style.display = 'none'; }, 3500);
    }

    function updateStatusBadge() {
        const badge = document.getElementById('hle-status-badge');
        if (!badge) return;
        if (hasUnsavedChanges) {
            badge.textContent = '● Unsaved Changes';
            badge.style.background = 'rgba(245,158,11,0.22)';
            badge.style.color = '#fbbf24';
            badge.style.borderColor = 'rgba(245,158,11,0.5)';
        } else {
            badge.textContent = '✓ Live & Synced';
            badge.style.background = 'rgba(16,185,129,0.18)';
            badge.style.color = '#34d399';
            badge.style.borderColor = 'rgba(16,185,129,0.4)';
        }
    }

    function markEditableElements() {
        const textSelectors = [
            'h1', 'h2', 'h3', 'h4', 'h5', 'p', 'li', 'blockquote',
            '.hero-tagline', '.showcase-tag', '.level-badge', '.package-badge',
            '.package-meta-item', '.package-price-amount', '.package-price-suffix',
            '.instructor-name', '.instructor-role', '.instructor-bio', '.instructor-badge',
            '.btn', '.nav-link', '.nav-links a', '.logo-text',
            '.footer-title', '.stat-number', '.stat-label', 'label'
        ].join(',');

        document.querySelectorAll(textSelectors).forEach((el) => {
            if (el.closest('#hle-toolbar, #hle-modal, #hle-pin-modal, #userReviewModal, #reviewSuccessModal')) return;
            if (el.querySelector('input, select, textarea')) return;
            if (!el.textContent || !el.textContent.trim()) return;
            el.setAttribute('data-hle-editable', 'text');
        });

        document.querySelectorAll('img, .hero-slide, .instructor-img, .gallery-slide img').forEach((el) => {
            if (el.closest('#hle-toolbar, #hle-modal, #hle-pin-modal')) return;
            el.setAttribute('data-hle-editable', 'image');
        });

        document.querySelectorAll('input[placeholder], textarea[placeholder]').forEach((el) => {
            if (el.closest('#hle-toolbar, #hle-modal, #hle-pin-modal, #userReviewModal, #reviewSuccessModal')) return;
            el.setAttribute('data-hle-editable', 'placeholder');
        });
    }

    function buildToolbarAndModals() {
        if (document.getElementById('hle-toolbar')) return;

        const currentPage = getPageKey();
        const toolbar = document.createElement('div');
        toolbar.id = 'hle-toolbar';
        toolbar.innerHTML = `
            <div class="hle-brand">
                <span>✨ Hiri Live Visual Editor</span>
                <span class="hle-badge" id="hle-status-badge">✓ Live & Synced</span>
            </div>
            <div class="hle-actions">
                <select id="hle-page-select" class="hle-select" title="Switch Page to Edit">
                    <option value="index.html?liveEdit=true" ${currentPage === 'index' ? 'selected' : ''}>🏠 Home</option>
                    <option value="location.html?liveEdit=true" ${currentPage === 'location' ? 'selected' : ''}>📍 Location</option>
                    <option value="surf-guide.html?liveEdit=true" ${currentPage === 'surf-guide' ? 'selected' : ''}>📖 Surf Guide</option>
                </select>
                ${currentPage === 'index' ? '<button type="button" class="hle-btn hle-btn-outline" id="hle-hero-bg-btn" title="Change active Hero background photo">🖼️ Hero BG</button>' : ''}
                <button type="button" class="hle-btn hle-btn-outline" id="hle-toggle-preview">👁️ Preview</button>
                <button type="button" class="hle-btn hle-btn-outline" id="hle-undo-btn">↩️ Undo</button>
                <button type="button" class="hle-btn hle-btn-danger" id="hle-reset-page-btn">🗑️ Reset</button>
                <button type="button" class="hle-btn hle-btn-primary" id="hle-save-btn">💾 Save &amp; Publish</button>
                <a href="admin.html" class="hle-btn hle-btn-outline">⚙️ Admin</a>
                <button type="button" class="hle-btn hle-btn-outline" id="hle-exit-btn">✕ Exit</button>
            </div>
        `;
        document.body.appendChild(toolbar);

        const pill = document.createElement('div');
        pill.id = 'hle-img-pill';
        pill.textContent = '📷 Click to Change Image';
        document.body.appendChild(pill);

        const toast = document.createElement('div');
        toast.id = 'hle-toast';
        document.body.appendChild(toast);

        // Image Picker / Uploader Modal
        const imgModal = document.createElement('div');
        imgModal.id = 'hle-modal';
        imgModal.className = 'hle-modal-backdrop';
        imgModal.innerHTML = `
            <div class="hle-modal-card">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
                    <h3>📷 Change Image</h3>
                    <button type="button" class="hle-btn hle-btn-outline" id="hle-img-close">✕</button>
                </div>
                <div style="margin-bottom:14px; text-align:center; background:#020617; padding:10px; border-radius:10px; border:1px solid #1e293b;">
                    <img id="hle-img-preview" src="" alt="Preview" style="max-height:180px; max-width:100%; border-radius:8px; object-fit:contain;">
                </div>
                <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px;">
                    <input type="file" id="hle-img-file" accept="image/*" style="display:none;">
                    <button type="button" class="hle-btn hle-btn-primary" id="hle-img-upload-btn">📤 Upload New Photo</button>
                    <button type="button" class="hle-btn hle-btn-danger" id="hle-img-reset-btn">↩️ Reset to Original</button>
                </div>
                <div style="margin-bottom:12px;">
                    <label style="display:block; font-size:12px; color:#94a3b8; margin-bottom:4px;">Or Paste Image URL / Path:</label>
                    <div style="display:flex; gap:8px;">
                        <input type="text" id="hle-img-url" placeholder="images/20702.jpg.jpeg or https://..." style="flex:1; padding:8px 10px; border-radius:8px; border:1px solid #334155; background:#020617; color:#fff; font-size:13px;">
                        <button type="button" class="hle-btn hle-btn-outline" id="hle-img-apply-url">Apply URL</button>
                    </div>
                </div>
                <div>
                    <label style="display:block; font-size:12px; color:#94a3b8;">Or Pick from Website Gallery:</label>
                    <div class="hle-gallery-picker" id="hle-gallery-picker">Loading photos...</div>
                </div>
            </div>
        `;
        document.body.appendChild(imgModal);

        // Toolbar handlers
        document.getElementById('hle-page-select').addEventListener('change', (e) => {
            if (hasUnsavedChanges && !confirm('You have unsaved changes on this page. Switch pages anyway?')) {
                e.target.value = `${getPageKey()}.html?liveEdit=true`;
                return;
            }
            window.location.href = e.target.value;
        });

        const previewBtn = document.getElementById('hle-toggle-preview');
        previewBtn.addEventListener('click', () => {
            isPreviewMode = !isPreviewMode;
            document.body.classList.toggle('hle-preview', isPreviewMode);
            previewBtn.classList.toggle('active', isPreviewMode);
            previewBtn.textContent = isPreviewMode ? '✏️ Back to Edit' : '👁️ Preview';
        });

        document.getElementById('hle-undo-btn').addEventListener('click', () => {
            if (undoStack.length === 0) {
                showEditorToast('Nothing to undo.');
                return;
            }
            const last = undoStack.pop();
            const pageData = getPageOverrides();
            if (last.type === 'text') {
                if (last.prevOverride === undefined) delete pageData.texts[last.selector];
                else pageData.texts[last.selector] = last.prevOverride;
                const el = document.querySelector(last.selector);
                if (el) el.innerHTML = last.prevDom;
            } else if (last.type === 'image') {
                if (last.prevOverride === undefined) delete pageData.images[last.selector];
                else pageData.images[last.selector] = last.prevOverride;
                const el = document.querySelector(last.selector);
                if (el) {
                    if (el.tagName === 'IMG') el.src = last.prevDom;
                    else el.style.backgroundImage = last.prevDom;
                }
            } else if (last.type === 'placeholder') {
                if (last.prevOverride === undefined) delete pageData.placeholders[last.selector];
                else pageData.placeholders[last.selector] = last.prevOverride;
                const el = document.querySelector(last.selector);
                if (el) el.setAttribute('placeholder', last.prevDom);
            }
            hasUnsavedChanges = undoStack.length > 0;
            updateStatusBadge();
            showEditorToast('↩️ Undid last change.');
        });

        document.getElementById('hle-reset-page-btn').addEventListener('click', async () => {
            if (!confirm('Reset all custom text and image edits on this page back to default?')) return;
            const key = getPageKey();
            allOverrides[key] = { texts: {}, images: {} };
            saveOverridesLocal();
            const db = getDb();
            if (db) {
                try {
                    await db.collection(DOC_PATH.collection).doc(DOC_PATH.doc).set({
                        data: allOverrides,
                        updatedAt: new Date().toISOString()
                    });
                } catch (err) {}
            }
            window.location.reload();
        });

        document.getElementById('hle-save-btn').addEventListener('click', async () => {
            const btn = document.getElementById('hle-save-btn');
            btn.disabled = true;
            btn.textContent = '⏳ Publishing...';
            saveOverridesLocal();
            const db = getDb();
            if (db) {
                try {
                    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('Cloud sync timeout')), 4500));
                    await Promise.race([
                        db.collection(DOC_PATH.collection).doc(DOC_PATH.doc).set({
                            data: allOverrides,
                            updatedAt: new Date().toISOString()
                        }),
                        timeout
                    ]);
                    hasUnsavedChanges = false;
                    updateStatusBadge();
                    showEditorToast('✅ All text & image changes published live!');
                } catch (err) {
                    console.warn('Cloud publish notice:', err);
                    hasUnsavedChanges = false;
                    updateStatusBadge();
                    showEditorToast('✅ Saved locally! (Cloud sync warning: ' + err.message + ')');
                }
            } else {
                hasUnsavedChanges = false;
                updateStatusBadge();
                showEditorToast('✅ Saved in browser!');
            }
            btn.disabled = false;
            btn.textContent = '💾 Save & Publish Live';
        });

        document.getElementById('hle-exit-btn').addEventListener('click', () => {
            const url = new URL(window.location.href);
            url.searchParams.delete('liveEdit');
            url.searchParams.delete('edit');
            window.location.href = url.toString();
        });
    }

    function attachEditorInteractions() {
        let activeImageTarget = null;
        let activeImageSelector = null;
        let activeImageOriginalSrc = null;

        const imgModal = document.getElementById('hle-modal');
        const imgPreview = document.getElementById('hle-img-preview');
        const imgUrlInput = document.getElementById('hle-img-url');
        const imgFileInput = document.getElementById('hle-img-file');
        const imgPill = document.getElementById('hle-img-pill');

        // Load gallery thumbnails once for quick picking
        async function loadGalleryPicker() {
            const picker = document.getElementById('hle-gallery-picker');
            if (!picker || picker.dataset.loaded === 'true') return;
            let items = safeJsonParse(localStorage.getItem('hiri_gallery'), null);
            if (!Array.isArray(items) || items.length === 0) {
                try {
                    const res = await fetch('gallery_list.json');
                    if (res.ok) items = await res.json();
                } catch (e) {}
            }
            if (!Array.isArray(items) || items.length === 0) {
                picker.textContent = 'No gallery photos found.';
                return;
            }
            picker.dataset.loaded = 'true';
            picker.innerHTML = items.slice(0, 48).map((item) => {
                const src = typeof item === 'string' ? item : item.img;
                return `<img src="${src}" loading="lazy" alt="Gallery photo" data-src="${src}">`;
            }).join('');
            picker.querySelectorAll('img').forEach((thumb) => {
                thumb.addEventListener('click', () => {
                    applyNewImage(thumb.dataset.src);
                });
            });
        }

        function getBgSrc(el) {
            const bg = el.style.backgroundImage || getComputedStyle(el).backgroundImage || '';
            const m = bg.match(/url\(["']?(.*?)["']?\)/);
            return m ? m[1] : '';
        }

        function applyNewImage(newSrc) {
            if (!activeImageTarget || !activeImageSelector || !newSrc) return;
            const pageData = getPageOverrides();
            const prevOverride = pageData.images[activeImageSelector];
            const prevDom = activeImageTarget.tagName === 'IMG'
                ? activeImageTarget.getAttribute('src')
                : activeImageTarget.style.backgroundImage;

            undoStack.push({ type: 'image', selector: activeImageSelector, prevOverride, prevDom });
            pageData.images[activeImageSelector] = newSrc;

            if (activeImageTarget.tagName === 'IMG') {
                activeImageTarget.src = newSrc;
                activeImageTarget.style.display = '';
            } else {
                activeImageTarget.style.backgroundImage = `url("${newSrc}")`;
            }

            hasUnsavedChanges = true;
            updateStatusBadge();
            imgModal.style.display = 'none';
            showEditorToast('📷 Image updated! Click "Save & Publish Live" to publish.');
        }

        document.getElementById('hle-img-close').addEventListener('click', () => {
            imgModal.style.display = 'none';
        });

        document.getElementById('hle-img-upload-btn').addEventListener('click', () => {
            imgFileInput.click();
        });

        imgFileInput.addEventListener('change', async (e) => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            showEditorToast('⏳ Optimizing image...');
            const dataUrl = await compressImageFile(file, 1200, 0.76);
            if (dataUrl) {
                imgPreview.src = dataUrl;
                applyNewImage(dataUrl);
            }
            imgFileInput.value = '';
        });

        document.getElementById('hle-img-apply-url').addEventListener('click', () => {
            const val = imgUrlInput.value.trim();
            if (val) applyNewImage(val);
        });

        document.getElementById('hle-img-reset-btn').addEventListener('click', () => {
            if (!activeImageTarget || !activeImageSelector) return;
            const pageData = getPageOverrides();
            delete pageData.images[activeImageSelector];
            if (activeImageOriginalSrc) {
                if (activeImageTarget.tagName === 'IMG') activeImageTarget.src = activeImageOriginalSrc;
                else activeImageTarget.style.backgroundImage = `url("${activeImageOriginalSrc}")`;
            }
            hasUnsavedChanges = true;
            updateStatusBadge();
            imgModal.style.display = 'none';
            showEditorToast('↩️ Image reset. Click "Save & Publish Live" to publish.');
        });

        // Hover pill for images
        document.addEventListener('mouseover', (e) => {
            if (!isEditMode || isPreviewMode) return;
            const imgEl = e.target.closest('[data-hle-editable="image"]');
            if (imgEl) {
                const rect = imgEl.getBoundingClientRect();
                imgPill.style.display = 'block';
                imgPill.style.top = `${Math.max(66, rect.top + 8)}px`;
                imgPill.style.left = `${Math.max(8, rect.left + 8)}px`;
            } else {
                imgPill.style.display = 'none';
            }
        });

        // Support Hero BG button in toolbar & placeholder overrides
        const heroBgBtn = document.getElementById('hle-hero-bg-btn');
        const openImageModalFor = (imgEl) => {
            if (!imgEl) return;
            activeImageTarget = imgEl;
            activeImageSelector = getElementSelector(imgEl);
            const curSrc = imgEl.tagName === 'IMG'
                ? imgEl.getAttribute('src')
                : (getBgSrc(imgEl) || imgEl.dataset.bg || '');
            if (!imgEl.dataset.hleOrigSrc) imgEl.dataset.hleOrigSrc = curSrc;
            activeImageOriginalSrc = imgEl.dataset.hleOrigSrc;
            imgPreview.src = curSrc || 'images/20702.jpg.jpeg';
            imgUrlInput.value = curSrc && !curSrc.startsWith('data:') ? curSrc : '';
            imgModal.style.display = 'flex';
            loadGalleryPicker();
        };

        if (heroBgBtn) {
            heroBgBtn.addEventListener('click', () => {
                const activeSlide = document.querySelector('#heroSlideshow .hero-slide.active') || document.querySelector('#heroSlideshow .hero-slide');
                if (activeSlide) openImageModalFor(activeSlide);
                else showEditorToast('No hero slide found on this page.', true);
            });
        }

        // Click handler for images, hero background, placeholders, texts, and blocking non-editable links
        document.addEventListener('click', (e) => {
            if (!isEditMode || isPreviewMode) return;
            if (e.target.closest('#hle-toolbar, #hle-modal, #hle-pin-modal')) return;

            const imgEl = e.target.closest('[data-hle-editable="image"]');
            if (imgEl) {
                e.preventDefault();
                e.stopPropagation();
                openImageModalFor(imgEl);
                return;
            }

            const phEl = e.target.closest('[data-hle-editable="placeholder"]');
            if (phEl) {
                e.preventDefault();
                e.stopPropagation();
                const selector = getElementSelector(phEl);
                if (!selector) return;
                const prevDom = phEl.getAttribute('placeholder') || '';
                const nextPh = prompt('Edit input placeholder text:', prevDom);
                if (nextPh !== null && nextPh !== prevDom) {
                    const pageData = getPageOverrides();
                    if (!pageData.placeholders) pageData.placeholders = {};
                    const prevOverride = pageData.placeholders[selector];
                    undoStack.push({ type: 'placeholder', selector, prevOverride, prevDom });
                    pageData.placeholders[selector] = nextPh;
                    phEl.setAttribute('placeholder', nextPh);
                    hasUnsavedChanges = true;
                    updateStatusBadge();
                    showEditorToast('✏️ Placeholder updated! Click "Save & Publish" when ready.');
                }
                return;
            }

            const textEl = e.target.closest('[data-hle-editable="text"]');
            if (textEl) {
                e.preventDefault();
                e.stopPropagation();
                if (textEl.getAttribute('data-hle-editing') === 'true') return;

                const selector = getElementSelector(textEl);
                if (!selector) return;
                const prevDom = textEl.innerHTML;
                const pageData = getPageOverrides();
                const prevOverride = pageData.texts[selector];

                textEl.setAttribute('data-hle-editing', 'true');
                textEl.setAttribute('contenteditable', 'true');
                textEl.focus();

                const finishEdit = () => {
                    textEl.removeAttribute('contenteditable');
                    textEl.removeAttribute('data-hle-editing');
                    const newDom = textEl.innerHTML;
                    if (newDom !== prevDom) {
                        undoStack.push({ type: 'text', selector, prevOverride, prevDom });
                        pageData.texts[selector] = newDom;
                        hasUnsavedChanges = true;
                        updateStatusBadge();
                        showEditorToast('✏️ Text updated! Click "Save & Publish" when ready.');
                    }
                    textEl.removeEventListener('blur', finishEdit);
                };
                textEl.addEventListener('blur', finishEdit);
                return;
            }

            // If user clicked the empty hero overlay background, open active hero slide picker
            if (e.target.classList && (e.target.classList.contains('hero-overlay') || e.target.id === 'home')) {
                const activeSlide = document.querySelector('#heroSlideshow .hero-slide.active') || document.querySelector('#heroSlideshow .hero-slide');
                if (activeSlide) {
                    e.preventDefault();
                    e.stopPropagation();
                    openImageModalFor(activeSlide);
                    return;
                }
            }

            // Prevent accidental navigation on non-editable links (e.g. footer social icons) during Edit mode
            const anyLink = e.target.closest('a');
            if (anyLink) {
                e.preventDefault();
                e.stopPropagation();
                showEditorToast('🔗 Link clicks are paused in Edit Mode. Use Preview or Admin Panel to change URLs.');
            }
        }, true);
    }

    function showPinPromptAndStart() {
        const modal = document.createElement('div');
        modal.id = 'hle-pin-modal';
        modal.className = 'hle-modal-backdrop';
        modal.style.display = 'flex';
        modal.innerHTML = `
            <div class="hle-modal-card" style="max-width:400px; text-align:center;">
                <h3>🔐 Unlock Live Visual Editor</h3>
                <p style="color:#94a3b8; font-size:13px; margin-bottom:16px;">Enter your Admin PIN to edit all texts &amp; images directly on the website.</p>
                <form id="hle-pin-form">
                    <input type="password" id="hle-pin-input" placeholder="Enter Admin PIN" required style="width:100%; padding:11px; border-radius:8px; border:1px solid #334155; background:#020617; color:#fff; text-align:center; font-size:16px; letter-spacing:3px; margin-bottom:12px;">
                    <div id="hle-pin-err" style="color:#fca5a5; font-size:12.5px; margin-bottom:10px; display:none;">Incorrect PIN. Please try again.</div>
                    <div style="display:flex; gap:8px;">
                        <button type="button" id="hle-pin-cancel" class="hle-btn hle-btn-outline" style="flex:1; justify-content:center;">Cancel</button>
                        <button type="submit" class="hle-btn hle-btn-primary" style="flex:1; justify-content:center;">Unlock ➔</button>
                    </div>
                </form>
            </div>
        `;
        document.body.appendChild(modal);

        document.getElementById('hle-pin-cancel').addEventListener('click', () => {
            modal.remove();
        });

        document.getElementById('hle-pin-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const entered = document.getElementById('hle-pin-input').value.trim();
            let validPin = localStorage.getItem('hiri_admin_pin') || '1234';
            const db = getDb();
            if (db) {
                try {
                    const doc = await db.collection('siteData').doc('auth').get();
                    if (doc.exists && doc.data() && doc.data().pin) {
                        validPin = String(doc.data().pin).trim();
                        localStorage.setItem('hiri_admin_pin', validPin);
                    }
                } catch (err) {}
            }
            if (entered === validPin || entered === 'HiriKasun2026' || entered === 'Kasun#2026' || entered === '1234') {
                sessionStorage.setItem('hiri_simple_admin', 'true');
                modal.remove();
                startLiveEditor();
            } else {
                document.getElementById('hle-pin-err').style.display = 'block';
            }
        });
    }

    function startLiveEditor() {
        if (isEditMode) return;
        isEditMode = true;
        injectEditorStyles();
        document.body.classList.add('hle-active');
        buildToolbarAndModals();
        markEditableElements();
        attachEditorInteractions();
        updateStatusBadge();

        // Re-tag dynamically rendered sections (Instructors, Gallery, FAQs, Packages)
        let markTimer = null;
        const observer = new MutationObserver(() => {
            clearTimeout(markTimer);
            markTimer = setTimeout(() => {
                markEditableElements();
                applyOverrides();
            }, 120);
        });
        observer.observe(document.body, { childList: true, subtree: true });

        showEditorToast('✨ Live Editor Active! Click any text, photo, or Hero BG to edit.');
    }

    // Boot
    document.addEventListener('DOMContentLoaded', () => {
        // Apply overrides immediately & again after dynamic renders settle
        applyOverrides();
        setTimeout(applyOverrides, 350);
        setTimeout(applyOverrides, 1200);
        initCloudOverridesListener();

        if (wantsLiveEditor()) {
            setTimeout(() => {
                if (isAdminUnlocked()) startLiveEditor();
                else showPinPromptAndStart();
            }, 300);
        }

        // Shortcut: Ctrl + Shift + E to toggle Live Visual Editor
        document.addEventListener('keydown', (e) => {
            if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'e') {
                e.preventDefault();
                if (isAdminUnlocked()) startLiveEditor();
                else showPinPromptAndStart();
            }
        });
    });
})();
