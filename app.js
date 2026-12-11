// ============================================================================
// FILE: app.js
// BAGIAN 1: KONFIGURASI, STATE, AUTH & NAVIGASI
// ============================================================================

/**
 * 1. KONFIGURASI FIREBASE
 */
const firebaseConfig = {
  apiKey: "AIzaSyA_c1tU70FM84Qi_f_aSaQ-YVLo_18lCkI",
  authDomain: "reservasi-dolan-sawah.firebaseapp.com",
  projectId: "reservasi-dolan-sawah",
  storageBucket: "reservasi-dolan-sawah.appspot.com",
  messagingSenderId: "213151400721",
  appId: "1:213151400721:web:e51b0d8cdd24206cf682b0"
};

// Inisialisasi Firebase (Cek agar tidak double init)
if (!firebase.apps.length) {
    firebase.initializeApp(firebaseConfig);
} else {
    firebase.app(); 
}

const db = firebase.firestore();
// Cache offline: data terakhir tetap terbaca saat sinyal putus, tulisan menyusul saat online lagi.
db.enablePersistence({ synchronizeTabs: true }).catch(e => console.warn("Cache offline tidak aktif:", e.code));
const auth = firebase.auth();

// Set persistensi login (agar tidak logout saat refresh)
auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(console.error);


/**
 * 2. VARIABEL GLOBAL (STATE MANAGEMENT)
 * Variabel ini menyimpan data sementara agar aplikasi terasa cepat.
 */

// Konstanta Nama Bulan
const monthNames = [
    "Januari", "Februari", "Maret", "April", "Mei", "Juni", 
    "Juli", "Agustus", "September", "Oktober", "November", "Desember"
];

// --- Cache Data Transaksi ---
let dataReservasi = {};       // Data Kalender (Key: "MM-DD", Value: Array Data)
let allReservationsList = []; // List flat untuk statistik
let requestsCache = [];       // Cache Inbox Request
let allReservationsCache = null; // Cache Global untuk Analisis (Lazy Load)

// --- Listener Variables (PENTING: Untuk mematikan listener saat logout) ---
let unsubscribeReservations = null; 
let unsubscribeRequests = null;     

// --- Cache Data Master ---
let detailMenu = {};          // Format: { "Paket G": ["Nasi", "Ayam", ...] }
let menuPrices = {};          // Format: { "Paket G": 50000 }
let locationsData = {};       // Format: { "lantai-1": {name, capacity} }

// --- State Navigasi & Kalender ---
let tanggalDipilih = '';      // Format "MM-DD"
let currentMonth = new Date().getMonth();
let currentYear = new Date().getFullYear();
let currentSortMode = 'jam';  // Default sorting list

// --- State Analisis & Fitur Lain ---
let analysisYear = new Date().getFullYear();
let analysisMonth = 'all'; 
let hasAutoOpened = false;       // Flag untuk Deep Link
let promoMessageCache = null;    
let allCustomersCache = [];      // Cache kontak untuk Broadcast

const BROADCAST_MESSAGE_KEY = 'dolanSawahBroadcastMessage'; 
const BG_STORAGE_KEY = 'dolanSawahBg';

// Pengaturan tagihan (PPN, persen DP, rekening). Bawaan di bawah; bisa diubah dari
// menu Pengaturan dan disimpan di Firestore: settings/business.
const DEFAULT_BUSINESS_CONFIG = {
    ppnPercent: 10,
    dpPercent: 50,
    accountName: 'Oktavianus Dwi Wahyu Widyanarka',
    banks: [
        { name: 'BCA', number: '0132021439' },
        { name: 'Mandiri', number: '1360034582244' },
        { name: 'BRI', number: '008101001911567' }
    ]
};
let businessConfig = JSON.parse(JSON.stringify(DEFAULT_BUSINESS_CONFIG));
let allReservationsCacheAt = 0; // kapan cache analisis terakhir diisi 

// --- Referensi DOM Global ---
const loadingOverlay = document.getElementById('loadingOverlay');
const toast = document.getElementById('toast');
const overlay = document.getElementById('overlay');


/**
 * 3. SISTEM OTENTIKASI (AUTH)
 */
auth.onAuthStateChanged(user => {
    const loginContainer = document.getElementById('login-container');
    const appLayout = document.getElementById('app-layout');
    
    if (user) {
        // --- USER LOGIN SUKSES ---
        console.log("Auth: User terhubung (" + user.email + ")");
        
        if(loginContainer) loginContainer.style.display = 'none';
        if(appLayout) {
            appLayout.style.display = 'flex'; 
            
            // Animasi masuk halus
            setTimeout(() => {
                appLayout.style.opacity = 1;
                // REQUEST: Default masuk ke Kalender Utama
                if(!document.querySelector('.content-section.active')) {
                    switchTab('calendar');
                }
            }, 100);
        }
        
        updateHeaderDate();
        applySavedBackground(); 
        initializeApp(); // Mulai tarik data dari database
        
    } else {
        // --- USER LOGOUT ---
        console.log("Auth: User logout");
        
        if(loginContainer) loginContainer.style.display = 'flex';
        if(appLayout) appLayout.style.display = 'none';
        cleanupApp(); // Bersihkan memori/listener
    }
});


/**
 * 4. FUNGSI INISIALISASI & LOAD DATA MASTER
 */
function initializeApp() { 
  showLoader();
  console.log("System: Memulai Inisialisasi...");

  try {
    // 1. Cek Parameter URL (Deep Link dari WA)
    const urlParams = new URLSearchParams(window.location.search);
    const paramDate = urlParams.get('date');

    if (paramDate) {
        const d = new Date(paramDate);
        if (!isNaN(d.getTime())) {
            currentMonth = d.getMonth();
            currentYear = d.getFullYear();
        }
    }

    // 2. Load Data Utama (Kalender & Inbox)
    setTimeout(() => {
        if (typeof loadReservationsForCurrentMonth === 'function') {
            loadReservationsForCurrentMonth(); 
        }
        if (typeof initInboxListener === 'function') {
            initInboxListener(); // Ini akan mengupdate Lonceng Notifikasi
        }
    }, 100);

    // 3. Load Data Master (Menu & Lokasi) di Background
    loadMenus().catch(e => console.warn("Menu load bg error:", e));
    loadLocations().catch(e => console.warn("Loc load bg error:", e));
    loadBusinessConfig();
    
  } catch (e) {
    console.error("Critical Init Error:", e);
  } finally {
    setTimeout(() => hideLoader(), 800);
  }
}

// Load Data Menu dari Firestore
async function loadMenus() {
  try {
    const snapshot = await db.collection('menus').get();
    detailMenu = {};
    menuPrices = {}; 
    const previewList = document.getElementById('preview-menu-list');
    let htmlContent = '';

    snapshot.forEach(doc => {
        const data = doc.data();
        detailMenu[doc.id] = data.details || []; 
        menuPrices[doc.id] = data.price || 0;
        
        htmlContent += `<div class="menu-item" style="padding:10px; border-bottom:1px solid #eee;"><b>${escapeHtml(doc.id)}</b> - Rp ${formatRupiah(data.price)}</div>`;
    });
    
    if(previewList) previewList.innerHTML = htmlContent || '<p style="padding:10px;">Belum ada menu.</p>';
    console.log("Data Master: Menu loaded.");
  } catch (e) { console.warn("Gagal load menu:", e); }
}

// Load Data Lokasi dari Firestore
async function loadLocations() {
    try {
        const snapshot = await db.collection('locations').get();
        locationsData = {};
        const previewList = document.getElementById('preview-location-list');
        let htmlContent = '';

        snapshot.forEach(doc => {
            const data = doc.data();
            locationsData[doc.id] = { name: data.name, capacity: data.capacity };
            htmlContent += `<div class="menu-item" style="padding:10px; border-bottom:1px solid #eee;"><b>${escapeHtml(data.name)}</b> (Kap: ${escapeHtml(data.capacity)})</div>`;
        });

        if(previewList) previewList.innerHTML = htmlContent || '<p style="padding:10px;">Belum ada lokasi.</p>';
        console.log("Data Master: Lokasi loaded.");
    } catch (e) { console.warn("Gagal load lokasi:", e); }
}

// --- Login & Logout Handlers ---

function handleLogin() {
  const email = document.getElementById('loginEmail').value.trim();
  const pass = document.getElementById('loginPassword').value;
  const errEl = document.getElementById('login-error');
  
  if (!email || !pass) { 
      errEl.style.display='block'; 
      errEl.textContent='Isi semua field.'; 
      return; 
  }
  
  showLoader();
  auth.signInWithEmailAndPassword(email, pass)
    .then(() => {
        errEl.style.display = 'none';
        // Auth listener akan menangani redirect
    })
    .catch(err => { 
      console.error(err);
      errEl.textContent = 'Login gagal. Cek email/password.'; 
      errEl.style.display = 'block'; 
    })
    .finally(() => hideLoader());
}

async function handleLogout() {
    if (await confirmDialog("Keluar?", "Yakin ingin keluar dari sistem?", "Ya, keluar")) {
        showLoader();
        auth.signOut().then(() => {
            location.reload();
        });
    }
}

function cleanupApp() {
    if (unsubscribeReservations) unsubscribeReservations();
    if (unsubscribeRequests) unsubscribeRequests();
    dataReservasi = {};
    requestsCache = [];
}

// --- Navigasi Tab ---

function switchTab(tabId) {
    // Sembunyikan semua tab
    document.querySelectorAll('.content-section').forEach(el => {
        el.classList.remove('active');
        el.style.display = 'none'; 
    });
    
    // Tampilkan tab target
    const target = document.getElementById('tab-' + tabId);
    if (target) {
        target.style.display = 'block';
        setTimeout(() => target.classList.add('active'), 10);
    }
    
    // Update Menu Sidebar Active State
    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(item => {
        // Cek onclick attribute untuk mencocokkan tab
        if(item.getAttribute('onclick') && item.getAttribute('onclick').includes(tabId)) {
            item.classList.add('active');
        }
    });

    // Update Title Header sesuai Tab
    const tEl = document.getElementById('page-title');
    if(tEl) {
        if(tabId === 'calendar') tEl.innerText = "Kalender Utama";
        else if(tabId === 'dashboard') tEl.innerText = "Statistik & Overview";
        else if(tabId === 'inbox') tEl.innerText = "Inbox Request";
        else if(tabId === 'data') tEl.innerText = "Data Master";
        else if(tabId === 'analysis') tEl.innerText = "Analisis Bisnis";
        else if(tabId === 'broadcast') tEl.innerText = "Broadcast WA";
        else if(tabId === 'settings') tEl.innerText = "Pengaturan";
        else if(tabId === 'modDash') tEl.innerText = "Dasbor Admin";
        else if(tabId === 'modResv') tEl.innerText = "Reservasi V6";
        else tEl.innerText = tabId.charAt(0).toUpperCase() + tabId.slice(1);
    }
    
    const mEl = document.getElementById('mobile-date-display');
    if(mEl) mEl.innerText = tabId === 'calendar' ? 'Manage Schedule' : 'System Manager';

    // Auto close sidebar di mobile
    if(window.innerWidth < 768) {
        const sb = document.getElementById('sidebar');
        if(sb && sb.classList.contains('open')) toggleSidebar();
    }
    
    if (tabId === 'settings') renderBusinessSettings();
    if (tabId === 'modDash' || tabId === 'modResv') openModule(tabId);

    // Trigger Lazy Load untuk Analysis
    if(tabId === 'analysis' && typeof runUIAnalysis === 'function') {
        if(typeof initAnalysisFilters === 'function') initAnalysisFilters();
        runUIAnalysis();
    }
}

function toggleSidebar() {
    const sb = document.getElementById('sidebar');
    const ov = document.getElementById('sidebarOverlay');
    const btn = document.getElementById('mobile-toggle');
    const icon = btn.querySelector('i');

    if(sb.classList.contains('open')) {
        sb.classList.remove('open');
        if(ov) ov.classList.remove('active');
        icon.classList.remove('fa-times');
        icon.classList.add('fa-bars');
    } else {
        sb.classList.add('open');
        if(ov) ov.classList.add('active');
        icon.classList.remove('fa-bars');
        icon.classList.add('fa-times');
    }
}

function updateHeaderDate() {
    const el = document.getElementById('current-date-display');
    if(el) {
        const d = new Date();
        el.innerText = d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    }
}
// ============================================================================
// FILE: app.js
// BAGIAN 2: INBOX SYSTEM, NOTIFIKASI LONCENG & ACTIONS
// ============================================================================

/**
 * 5. SISTEM INBOX & LISTENER REQUEST (REALTIME)
 * Mendengarkan data masuk di koleksi 'reservation_requests'.
 */
function initInboxListener() {
    // Bersihkan listener lama untuk mencegah memory leak
    if (unsubscribeRequests) unsubscribeRequests();
    
    console.log("System: Mengaktifkan Listener Inbox...");
    
    unsubscribeRequests = db.collection('reservation_requests')
        .onSnapshot(snapshot => {
            // 1. Update Cache Lokal
            // Permintaan ditolak / kedaluwarsa disimpan (tidak dihapus) tapi tidak tampil di inbox -- sama seperti dasbor 5672231.
            requestsCache = snapshot.docs.map(d => ({
                id: d.id, 
                ...d.data()
            })).filter(r => r.status !== 'ditolak' && r.status !== 'kedaluwarsa');
            // Terbaru di atas; yang tanpa createdAt dianggap terbaru agar tidak terlewat
            const ts = r => (r.createdAt && r.createdAt.seconds) ? r.createdAt.seconds : Infinity;
            requestsCache.sort((a, b) => ts(b) - ts(a));
            
            // 2. Render Ulang UI Tab Inbox
            renderInboxUI();
            
            // 3. Update Semua Badge Notifikasi (Sidebar, Dashboard, & HEADER)
            updateInboxBadges();
            
            // 4. Update Isi Dropdown Lonceng (Fitur Baru)
            updateNotificationDropdown();
            
        }, err => {
            console.error("Inbox Listener Error:", err);
        });
}

/**
 * UPDATE BADGE (ANGKA MERAH)
 * Mengupdate angka di Sidebar, Widget Dashboard, dan Lonceng Header.
 */
function updateInboxBadges() {
    const count = requestsCache.length;
    
    // A. Badge Sidebar
    const badgeSidebar = document.getElementById('sidebar-badge');
    if (badgeSidebar) {
        if(count > 0) {
            badgeSidebar.style.display = 'inline-block';
            badgeSidebar.textContent = count > 99 ? '99+' : count;
        } else {
            badgeSidebar.style.display = 'none';
        }
    }
    
    // B. Badge Widget Dashboard (Statistik)
    const statPending = document.getElementById('stat-pending-count');
    if (statPending) statPending.textContent = count;

    // C. Badge Lonceng Header (Desktop & Mobile)
    const bellBadge = document.getElementById('notification-badge');
    const mobileBadge = document.getElementById('notification-badge-mobile');
    
    if (bellBadge) {
        bellBadge.textContent = count;
        bellBadge.style.display = count > 0 ? 'flex' : 'none';
    }
    if (mobileBadge) {
        mobileBadge.style.display = count > 0 ? 'block' : 'none';
    }
}

/**
 * [BARU] UPDATE DROPDOWN LONCENG
 * Mengisi dropdown header dengan list Pending Request.
 */
function updateNotificationDropdown() {
    const ul = document.getElementById('notification-list-ul');
    if (!ul) return;
    
    // Jika kosong
    if (requestsCache.length === 0) {
        ul.innerHTML = `
            <li style="padding:20px; text-align:center; color:var(--text-muted);">
                <i class="far fa-check-circle" style="font-size:1.5rem; margin-bottom:5px; opacity:0.5;"></i>
                <div style="font-size:0.9rem;">Tidak ada permintaan baru.</div>
            </li>`;
        return;
    }

    // Ambil maksimal 5 request terbaru untuk dropdown
    const topReqs = requestsCache.slice(0, 5);
    
    ul.innerHTML = topReqs.map(r => `
        <li class="notification-item" onclick="switchTab('inbox')">
            <div style="display:flex; justify-content:space-between; align-items:flex-start;">
                <b style="color:var(--text-main); font-size:0.9rem;">${escapeHtml(r.nama)}</b>
                <span style="font-size:0.75rem; color:var(--primary); background:#ecfdf5; padding:2px 6px; border-radius:4px; white-space:nowrap;">
                    ${escapeHtml(r.date)}
                </span>
            </div>
            <div style="font-size:0.8rem; color:var(--text-muted); margin-top:4px; display:flex; align-items:center; gap:5px;">
                <span><i class="fas fa-users"></i> ${escapeHtml(r.jumlah)}</span> &bull; 
                <span><i class="far fa-clock"></i> ${escapeHtml(r.jam)}</span>
            </div>
            <div style="font-size:0.75rem; color:#64748b; margin-top:2px;">
                ${escapeHtml(r.tempat)}
            </div>
        </li>
    `).join('');
}


/**
 * RENDER TAMPILAN TAB INBOX (KARTU LENGKAP)
 */
function renderInboxUI() {
    const container = document.getElementById('inbox-container');
    if (!container) return; 

    // Tampilan Kosong
    if (requestsCache.length === 0) {
        container.innerHTML = `
        <div style="grid-column:1/-1; text-align:center; padding:60px 20px; color:var(--text-muted);">
            <div style="font-size:3rem; opacity:0.3; margin-bottom:15px;"><i class="fas fa-inbox"></i></div>
            <h4 style="margin:0;">Inbox Bersih</h4>
            <p style="font-size:0.9rem; margin-top:5px;">Tidak ada permintaan reservasi baru saat ini.</p>
        </div>`;
        return;
    }

    // Render Cards
    container.innerHTML = requestsCache.map(r => {
        // Generate Rincian Menu & Harga
        let menuHtml = '<div style="color:#999; font-style:italic; font-size:0.85rem; padding:10px;">Tidak ada detail menu</div>';
        
        if(r.menus && Array.isArray(r.menus) && r.menus.length > 0) {
            const listItems = r.menus.map(m => {
                // Kalkulasi harga per item (menggunakan cache menuPrices dari Bagian 1)
                const unitPrice = menuPrices[m.name] || 0;
                const subtotal = unitPrice * m.quantity;
                
                return `
                <div style="display:flex; justify-content:space-between; font-size:0.85rem; padding:4px 0; border-bottom:1px solid rgba(0,0,0,0.05);">
                    <span><b>${escapeHtml(m.quantity)}x</b> ${escapeHtml(m.name)}</span>
                    <span style="color:var(--text-muted);">Rp ${formatRupiah(subtotal)}</span>
                </div>`;
            }).join('');
            
            menuHtml = `<div style="padding:10px;">${listItems}</div>`;
        }

        // Label Sumber (Via Web / Manual)
        const viaBadge = r.via 
            ? `<span class="req-via" style="background:#e0f2fe; color:#0284c7; padding:2px 8px; border-radius:6px; font-size:0.75rem; font-weight:600;">${escapeHtml(r.via)}</span>` 
            : `<span class="req-via" style="background:#f1f5f9; color:#64748b; padding:2px 8px; border-radius:6px; font-size:0.75rem; font-weight:600;">Web</span>`;

        return `
        <div class="request-card glass-card" style="margin-bottom: 20px;">
            <div class="request-header" style="display:flex; justify-content:space-between; margin-bottom:15px; border-bottom:1px solid rgba(0,0,0,0.05); padding-bottom:10px;">
                <div>
                    <div class="req-name" style="font-size:1.1rem; font-weight:700;">${escapeHtml(r.nama)}</div>
                    <div style="font-size:0.8rem; color:var(--text-muted); margin-top:2px;">${escapeHtml(r.nomorHp || '-')}</div>
                </div>
                ${viaBadge}
            </div>
            
            <div class="req-details">
                <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px; margin-bottom:10px;">
                    <div style="background:rgba(255,255,255,0.6); padding:8px; border-radius:10px; text-align:center; border:1px solid rgba(0,0,0,0.05);">
                        <i class="far fa-calendar-alt" style="color:var(--primary); margin-bottom:4px;"></i>
                        <div style="font-weight:700; font-size:0.9rem;">${escapeHtml(r.date)}</div>
                    </div>
                    <div style="background:rgba(255,255,255,0.6); padding:8px; border-radius:10px; text-align:center; border:1px solid rgba(0,0,0,0.05);">
                        <i class="far fa-clock" style="color:var(--primary); margin-bottom:4px;"></i>
                        <div style="font-weight:700; font-size:0.9rem;">${escapeHtml(r.jam)}</div>
                    </div>
                </div>
                <div style="display:flex; justify-content:space-between; padding:0 5px; font-size:0.9rem; color:var(--text-main); margin-bottom:10px;">
                    <span><i class="fas fa-users" style="color:var(--primary);"></i> <b>${escapeHtml(r.jumlah)}</b> Orang</span>
                    <span><i class="fas fa-map-marker-alt" style="color:var(--primary);"></i> ${escapeHtml(r.tempat)}</span>
                </div>
            </div>
            
            <div class="req-menu-box" style="margin:15px 0; background:#fffbeb; border:1px dashed var(--accent); border-radius:10px;">
                <div style="font-size:0.75rem; font-weight:700; text-transform:uppercase; color:var(--accent); margin-bottom:5px; padding:10px 10px 0 10px;">Rincian Pesanan</div>
                ${menuHtml}
            </div>
            
            ${r.tambahan ? `
            <div style="font-size:0.85rem; color:#d97706; background:rgba(255,251,235,0.8); padding:10px; border-radius:10px; margin-bottom:15px; border-left:3px solid #f59e0b;">
                <i class="fas fa-sticky-note"></i> <b>Catatan:</b> ${escapeHtml(r.tambahan)}
            </div>` : ''}
            
            <div class="req-actions" style="display:grid; grid-template-columns: 1fr 1fr 1fr; gap:10px;">
                <button class="btn-icon whatsapp" style="width:100%; border-radius:10px;" onclick="prepareInboxChat('${escapeForJsAttr(r.id)}')" title="Hubungi Pelanggan" aria-label="Hubungi lewat WhatsApp">
                    <i class="fab fa-whatsapp"></i><span class="act-lbl">Chat</span>
                </button>
                <button class="btn-icon danger" style="width:100%; border-radius:10px;" onclick="rejectRequest('${escapeForJsAttr(r.id)}')" title="Tolak" aria-label="Tolak permintaan">
                    <i class="fas fa-times"></i><span class="act-lbl">Tolak</span>
                </button>
                <button class="btn-icon primary" style="width:100%; border-radius:10px;" onclick="approveRequest('${escapeForJsAttr(r.id)}')" title="Setujui" aria-label="Setujui permintaan">
                    <i class="fas fa-check"></i><span class="act-lbl">Setujui</span>
                </button>
            </div>
        </div>`;
    }).join('');
}


/**
 * FITUR CHAT INBOX (KONFIRMASI + TAGIHAN)
 * Update: Menambahkan PPN 10%, Detail Bank Lengkap, dan Hitungan DP Otomatis
 */
function prepareInboxChat(id) {
    const r = requestsCache.find(item => item.id === id);
    if (!r) { showToast("Data permintaan tidak ditemukan", "error"); return; }

    let subTotal = 0;
    let orderSummary = "";
    
    // Kalkulasi Total Harga Menu
    if (r.menus && Array.isArray(r.menus)) {
        r.menus.forEach(m => {
            let unitPrice = menuPrices[m.name] || 0;
            let lineTotal = unitPrice * m.quantity;
            subTotal += lineTotal;
            // Format baris menu
            orderSummary += `- ${m.name} (${m.quantity}x) : Rp ${formatRupiah(lineTotal)}\n`;
        });
    }
    
    // Kalkulasi Pajak & Grand Total
    let ppn = subTotal * (businessConfig.ppnPercent / 100);
    let grandTotal = subTotal + ppn;
    let dpAmount = grandTotal * (businessConfig.dpPercent / 100);

    // Template Pesan
    let msg = `Halo Kak *${r.nama}* 👋,\n` +
        `Terima kasih telah melakukan reservasi di *Dolan Sawah*.\n\n` +
        `Berikut detail pesanan Anda:\n` +
        `🗓 Tanggal: ${r.date}\n` +
        `⏰ Jam: ${r.jam}\n` +
        `👥 Jumlah: ${r.jumlah} Orang\n` +
        `📍 Tempat: ${r.tempat}\n\n` +
        `*Rincian Pesanan:*\n` +
        `${orderSummary || '- (Belum ada menu spesifik)\n'}\n` +
        `----------------------------------\n` +
        `Subtotal: Rp ${formatRupiah(subTotal)}\n` +
        `PPN (${businessConfig.ppnPercent}%): Rp ${formatRupiah(ppn)}\n` +
        `*Total Tagihan: Rp ${formatRupiah(grandTotal)}*\n\n` +
        `----------------------------------\n` +
        `Untuk konfirmasi, mohon melakukan pembayaran *DP (${businessConfig.dpPercent}%)* sebesar:\n` +
        `👉 *Rp ${formatRupiah(dpAmount)}*\n\n` +
        `Silakan transfer ke salah satu rekening berikut:\n\n` +
        `*Rekening Dolan Sawah*\n\n` +
        
        
        
        bankInfoText() +
        `Mohon kirimkan bukti transfer ini untuk kami proses approve ✅. Terima kasih!`;

    if (!r.nomorHp) {
        showToast("Nomor HP pelanggan tidak tersedia", "error");
        return;
    }

    window.open(`https://wa.me/${cleanPhoneNumber(r.nomorHp)}?text=${encodeURIComponent(msg)}`, '_blank');
}


/**
 * LOGIKA APPROVE REQUEST (BATCH TRANSACTION)
 */
async function approveRequest(id) {
    const req = requestsCache.find(r => r.id === id);
    if(!req) return;
    if (!(await confirmCapacity(req.date, req.tempat, parseInt(req.jumlah) || 0))) return;

    // Tampilkan Dialog Input DP & Metode Bayar
    const { value: formValues } = await Swal.fire({
        title: `<h3 style="color:var(--primary)">Approve: ${escapeHtml(req.nama)}</h3>`,
        html: `
            <div style="text-align:left; margin-bottom:15px;">
                <label style="font-weight:600; font-size:0.9rem; color:#666;">Nominal DP Masuk (Rp)</label>
                <input id="swal-input-dp" type="number" class="swal2-input" placeholder="0" style="margin-top:5px; border-radius:10px;">
            </div>
            <div style="text-align:left;">
                <label style="font-weight:600; font-size:0.9rem; color:#666;">Metode Pembayaran</label>
                <select id="swal-input-type" class="swal2-select" style="display:block; width:100%; margin-top:5px; border-radius:10px;">
                    <option value="Transfer BCA">Transfer BCA</option>
                    <option value="Transfer Mandiri">Transfer Mandiri</option>
                    <option value="Transfer BRI">Transfer BRI</option>
                    <option value="QRIS">QRIS</option>
                    <option value="Cash">Cash</option>
                    <option value="Lainnya">Lainnya</option>
                </select>
            </div>`,
        focusConfirm: false,
        showCancelButton: true,
        confirmButtonText: 'Simpan & Approve',
        confirmButtonColor: '#059669', // Emerald Green
        cancelButtonText: 'Batal',
        preConfirm: () => {
            return {
                dp: document.getElementById('swal-input-dp').value,
                tipeDp: document.getElementById('swal-input-type').value
            }
        }
    });

    if (formValues) {
        showLoader();
        try {
            // Persiapkan Data Baru
            const newData = { 
                ...pickRequestFields(req), 
                createdAt: firebase.firestore.FieldValue.serverTimestamp(), 
                dp: Math.max(0, parseInt(formValues.dp) || 0),
                tipeDp: (parseInt(formValues.dp) > 0) ? formValues.tipeDp : '',
                thankYouSent: false
            };
            
            // Bersihkan properti ID dan metadata inbox
            delete newData.id;
            delete newData.via; 
            delete newData.status;

            // Transaksi: batal bila permintaan sudah diproses (dua klik / dua admin) agar tidak jadi duplikat
            const newResRef = db.collection('reservations').doc();
            const oldReqRef = db.collection('reservation_requests').doc(id);
            await db.runTransaction(async tx => {
                const snap = await tx.get(oldReqRef);
                if (!snap.exists) throw new Error('ALREADY_PROCESSED');
                tx.set(newResRef, newData);
                tx.delete(oldReqRef);
            });
            
            catatAudit('setujui', 'reservations', newResRef.id, req || null, newData);
            showToast('Berhasil! Data masuk ke kalender.', 'success');

        } catch (e) { 
            console.error("Approve Error:", e);
            showToast(e && e.message === 'INVALID_REQUEST' ? 'Data permintaan tidak valid, periksa isi kartu.' : (e && e.message === 'ALREADY_PROCESSED' ? 'Permintaan ini sudah diproses.' : 'Terjadi kesalahan sistem.'), 'error');
        } finally {
            hideLoader();
        }
    }
}

/**
 * LOGIKA REJECT REQUEST
 */
// Riwayat (audit_log) bersama dasbor 5672231: siapa menolak/menyetujui/menghapus apa. Gagal mencatat tidak boleh menghalangi aksi.
function catatAudit(aksi, koleksi, dokId, sebelum, sesudah) {
    try {
        const u = auth.currentUser;
        const entri = (window.ReservasiCore && ReservasiCore.buatCatatanAudit)
            ? ReservasiCore.buatCatatanAudit(aksi, koleksi, dokId, sebelum, sesudah, u && u.email)
            : { aksi, koleksi, dokId: String(dokId || ''), nama: String(((sesudah || sebelum || {}).nama) || '').slice(0, 80), tanggal: String(((sesudah || sebelum || {}).date) || ''), oleh: String((u && u.email) || ''), perubahan: {} };
        entri.via = 'Dolan Sawah Manager';
        entri.at = firebase.firestore.FieldValue.serverTimestamp();
        db.collection('audit_log').add(entri).catch(err => console.warn('audit_log gagal:', err && err.message));
    } catch (err) { console.warn('audit_log gagal:', err && err.message); }
}

async function rejectRequest(id) {
    const result = await Swal.fire({
        title: 'Tolak Permintaan?',
        text: "Permintaan ditandai ditolak dan hilang dari inbox (data tetap tersimpan).",
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        cancelButtonColor: '#94a3b8',
        confirmButtonText: 'Ya, Tolak',
        cancelButtonText: 'Batal'
    });

    if (result.isConfirmed) {
        showLoader();
        try {
            // TIDAK dihapus: dulu dihapus permanen tanpa jejak (reservasi hilang, 2026-12-11). Sekarang hanya status + catatan riwayat.
            const sebelum = requestsCache.find(x => x.id === id) || null;
            await db.collection('reservation_requests').doc(id).update({ status: 'ditolak', rejectedAt: firebase.firestore.FieldValue.serverTimestamp() });
            catatAudit('tolak', 'reservation_requests', id, sebelum, Object.assign({}, sebelum || {}, { status: 'ditolak' }));
            showToast('Permintaan ditolak.', 'success');
        } catch(e) { 
            console.error("Reject Error:", e);
            showToast('Gagal menghapus data.', 'error'); 
        } finally { 
            hideLoader(); 
        }
    }
}

// ============================================================================
// FILE: app.js
// BAGIAN 3: KALENDER CORE, RESERVASI LISTENER & WIDGET STATISTIK
// ============================================================================

/**
 * 6. LOAD RESERVASI BULANAN (REALTIME LISTENER)
 * Mengambil data reservasi range 1 bulan penuh.
 * Data ini digunakan untuk mewarnai Kalender DAN menghitung Statistik Dashboard harian.
 */
function loadReservationsForCurrentMonth() {
  // Matikan listener lama agar tidak menumpuk saat ganti bulan (Hemat Memori)
  if (unsubscribeReservations) unsubscribeReservations();
  
  showLoader();

  // Tentukan range tanggal (Tanggal 1 s/d Akhir Bulan)
  const monthStr = String(currentMonth + 1).padStart(2, '0');
  const startDate = `${currentYear}-${monthStr}-01`;
  
  // Cari tanggal terakhir bulan ini
  const lastDay = new Date(currentYear, currentMonth + 1, 0).getDate();
  const endDate = `${currentYear}-${monthStr}-${lastDay}`;
  
  console.log(`System: Memuat reservasi ${startDate} s/d ${endDate}`);

  unsubscribeReservations = db.collection('reservations')
    .where('date', '>=', startDate)
    .where('date', '<=', endDate)
    .onSnapshot( snapshot => {
        // Reset Cache Lokal
        dataReservasi = {};       // Grouping per tanggal (Key: "MM-DD")
        allReservationsList = []; // Flat list untuk statistik dashboard

        snapshot.forEach(doc => {
          const r = { id: doc.id, ...doc.data() };
          if (typeof r.date !== 'string' || r.date.length < 10) { console.warn('Reservasi tanpa tanggal valid dilewati:', doc.id); return; }
          
          // Masukkan ke Flat List (untuk widget dashboard)
          allReservationsList.push(r);

          // Masukkan ke Grouping Tanggal (untuk grid kalender)
          const dateKey = r.date.substring(5); // Ambil "MM-DD"
          
          if (!dataReservasi[dateKey]) {
              dataReservasi[dateKey] = [];
          }
          dataReservasi[dateKey].push(r);
        });
        
        // 1. Render Ulang Grid Kalender
        buatKalender();
        
        // 2. Update Widget & List di Halaman Statistik (Tab Dashboard)
        updateDashboardWidgets(allReservationsList);

        if (pendingPickDay) { const pd = pendingPickDay; pendingPickDay = 0; pilihTanggal(pd); }

        // 3. Cek Auto Open (Deep Link dari notifikasi WA)
        handleAutoOpen();

        // 4. Jika user sedang membuka detail tanggal tertentu, refresh list-nya secara realtime
        if (tanggalDipilih) {
            const q = (document.getElementById('detailSearchInput') || {}).value;
            if (q) filterReservations(q);
            else updateReservationList(dataReservasi[tanggalDipilih] || []);
        }
        
        hideLoader();
      }, 
      err => { 
          console.error("Reservation Listener Error:", err);
          showToast("Gagal memuat data kalender. Cek koneksi.", "error");
          hideLoader(); 
      }
    );
}


/**
 * 7. UPDATE DASHBOARD WIDGETS (STATISTIK)
 * Menghitung angka-angka statistik di tab "Statistik & Overview" secara otomatis.
 */
function updateDashboardWidgets(allData) {
    const todayStr = localDateStr();
    
    // --- Widget 1: Tamu Hari Ini ---
    const todayList = allData.filter(r => r.date === todayStr && isActive(r));
    const todayPax = todayList.reduce((s, r) => s + (parseInt(r.jumlah) || 0), 0);
    const statToday = document.getElementById('stat-today-count');
    if(statToday) statToday.innerHTML = `${todayPax} <small class="stat-sub">orang · ${todayList.length} reservasi</small>`;

    // --- Widget 2: Omzet DP Bulan Ini ---
    const totalDp = allData.reduce((acc, curr) => acc + (parseInt(curr.dp) || 0), 0);
    const statRev = document.getElementById('stat-revenue-month');
    if(statRev) statRev.textContent = 'Rp ' + formatRupiah(totalDp);

    // --- Widget List: Reservasi Terbaru (5 Terakhir) ---
    const recentListContainer = document.getElementById('dashboard-recent-list');
    if (recentListContainer) {
        // Sort berdasarkan waktu input (createdAt) descending
        const sortedRecent = [...allData].sort((a,b) => {
            const timeA = a.createdAt ? a.createdAt.seconds : 0;
            const timeB = b.createdAt ? b.createdAt.seconds : 0;
            return timeB - timeA;
        }).slice(0, 5); 

        if (sortedRecent.length === 0) {
            recentListContainer.innerHTML = '<p style="text-align:center; padding:20px; color:var(--text-muted);">Belum ada reservasi bulan ini.</p>';
        } else {
            recentListContainer.innerHTML = sortedRecent.map(r => `
                <div class="reservation-list-item" style="padding:10px; border-bottom:1px solid rgba(0,0,0,0.05); display:flex; justify-content:space-between; align-items:center;">
                    <div style="flex:1;">
                        <div style="font-weight:700; color:var(--text-main); font-size:0.9rem;">${escapeHtml(r.nama)}${r.status === 'batal' ? ' <span class="pill" style="background:#fee2e2;color:#991b1b;">Batal</span>' : ''}</div>
                        <div style="font-size:0.8rem; color:var(--text-muted); margin-top:2px;">
                            <i class="far fa-calendar"></i> ${escapeHtml(r.date)} &bull; <i class="far fa-clock"></i> ${escapeHtml(r.jam)}
                        </div>
                    </div>
                    <div style="text-align:right;">
                        <span class="pill" style="background:var(--primary-gradient); color:white; font-size:0.75rem;">${escapeHtml(r.jumlah)} Pax</span>
                        <div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">${escapeHtml(r.tempat)}</div>
                    </div>
                </div>
            `).join('');
        }
    }
}


/**
 * 8. RENDER GRID KALENDER (PRESISI)
 * Membuat kotak-kotak tanggal. Menggunakan Filler Divs agar hari Senin jatuh di kolom Senin.
 */
function buatKalender() {
  const calendarEl = document.getElementById('calendar');
  const monthYearEl = document.getElementById('monthYear');
  
  if(!calendarEl || !monthYearEl) return;

  calendarEl.innerHTML = ''; 
  monthYearEl.textContent = `${monthNames[currentMonth]} ${currentYear}`;
  
  // Logika Hari: Mencari hari apa tanggal 1 dimulai (0=Minggu, 1=Senin...)
  const firstDayIndex = new Date(currentYear, currentMonth, 1).getDay(); 
  
  // Total hari dalam bulan ini
  const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate(); 
  
  // Render Filler (Kotak transparan sebelum tanggal 1 agar hari pas)
  for (let i = 0; i < firstDayIndex; i++) { 
      calendarEl.insertAdjacentHTML('beforeend', `<div class="calendar-day disabled" style="cursor:default; background:transparent; border:none; box-shadow:none;"></div>`); 
  }
  
  // Render Tanggal 1 s/d Akhir
  for (let i = 1; i <= daysInMonth; i++) {
    const dateKey = `${String(currentMonth + 1).padStart(2, '0')}-${String(i).padStart(2, '0')}`;
    
    // Cek Status Hari Ini
    const isToday = new Date().toDateString() === new Date(currentYear, currentMonth, i).toDateString() ? 'today' : '';
    
    // Cek Status Terpilih (Highlight)
    const isSelected = dateKey === tanggalDipilih ? 'selected' : '';
    
    // Hitung Jumlah Reservasi pada tanggal ini
    const dailyData = (dataReservasi[dateKey] || []).filter(isActive);
    const countHTML = dailyData.length > 0 
        ? `<span class="reservation-count">${dailyData.length} Res</span>` 
        : '';
    
    calendarEl.insertAdjacentHTML('beforeend', `
      <div class="calendar-day ${isToday} ${isSelected}" onclick="pilihTanggal(${i})">
        <span class="day-number">${i}</span>
        ${countHTML}
      </div>`);
  }
}

/**
 * 9. INTERAKSI TANGGAL & NAVIGASI BULAN
 */
function pilihTanggal(day) {
  // Set global state
  tanggalDipilih = `${String(currentMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  
  // Refresh highlight di kalender
  buatKalender(); 
  
  // Ambil data spesifik tanggal ini
  const reservations = dataReservasi[tanggalDipilih] || [];
  
  // Update Judul Section Detail
  const viewTitle = document.getElementById('reservation-view-title');
  if(viewTitle) {
      viewTitle.innerHTML = `<i class="far fa-calendar-check"></i> ${day} ${monthNames[currentMonth]} ${currentYear}`;
  }
  
  // Reset Search Bar
  const searchInput = document.getElementById('detailSearchInput');
  if(searchInput) searchInput.value = ''; 
  
  // Render List Detail (Fungsi di Bagian 4)
  updateReservationList(reservations); 
  
  // Tampilkan Container Detail & Scroll ke sana
  const viewContainer = document.getElementById('reservation-view-container');
  if(viewContainer) {
      viewContainer.style.display = 'block';
      viewContainer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function kembaliKeKalender() {
  const viewContainer = document.getElementById('reservation-view-container');
  if(viewContainer) viewContainer.style.display = 'none';
  
  tanggalDipilih = ''; 
  buatKalender(); // Hapus highlight
}

// Navigasi Bulan
function navigateMonth(direction) {
    currentMonth += direction;
    if (currentMonth < 0) { currentMonth = 11; currentYear--; }
    if (currentMonth > 11) { currentMonth = 0; currentYear++; }
    
    kembaliKeKalender(); 
    loadReservationsForCurrentMonth(); 
}

const previousMonth = () => navigateMonth(-1);
const nextMonth = () => navigateMonth(1);

const goToToday = () => {
    const now = new Date();
    currentMonth = now.getMonth();
    currentYear = now.getFullYear();
    kembaliKeKalender();
    loadReservationsForCurrentMonth();
    showToast("Kembali ke bulan ini");
};

// Handle Deep Link (Auto Open via URL)
function handleAutoOpen() {
    const urlParams = new URLSearchParams(window.location.search);
    const shouldOpen = urlParams.get('autoOpen');
    
    if (shouldOpen && !hasAutoOpened) {
        const paramDate = urlParams.get('date');
        const paramSearch = urlParams.get('search');
        
        if (paramDate) {
            const d = new Date(paramDate);
            if (d.getMonth() === currentMonth && d.getFullYear() === currentYear) {
                const day = d.getDate();
                pilihTanggal(day);
                if(paramSearch) {
                    const searchInput = document.getElementById('detailSearchInput');
                    if(searchInput) {
                        searchInput.value = paramSearch;
                        filterReservations(paramSearch);
                    }
                }
                hasAutoOpened = true; 
                showToast("Membuka data reservasi...");
                // Bersihkan URL agar tidak trigger terus saat refresh
                window.history.replaceState({}, document.title, window.location.pathname);
            }
        }
    }
}
// ============================================================================
// FILE: app.js
// BAGIAN 4: DETAIL LIST, SORTING, FORM HANDLING & CRUD
// ============================================================================

/**
 * 10. FITUR SORTING & SEARCHING
 */
function toggleSortDropdown() {
    const d = document.getElementById('sort-dropdown');
    if (d) d.style.display = d.style.display === 'block' ? 'none' : 'block';
}

function applySort(mode) {
    currentSortMode = mode;
    showToast(`Diurutkan berdasarkan ${mode}`, 'info');
    
    // Sembunyikan dropdown
    const d = document.getElementById('sort-dropdown');
    if(d) d.style.display = 'none';
    
    // Refresh list dengan mode baru
    if (tanggalDipilih) {
        updateReservationList(dataReservasi[tanggalDipilih] || []);
    }
}

function filterReservations(query) {
  if (!tanggalDipilih || !dataReservasi[tanggalDipilih]) return;
  const q = query.toLowerCase();
  const rawList = dataReservasi[tanggalDipilih];
  
  const filtered = rawList.filter(r => 
    (r.nama && r.nama.toLowerCase().includes(q)) || 
    (r.tempat && r.tempat.toLowerCase().includes(q)) ||
    (r.nomorHp && r.nomorHp.includes(q)) ||
    (r.menus && r.menus.some(m => m.name.toLowerCase().includes(q))) ||
    (r.menu && r.menu.toLowerCase().includes(q))
  );
  updateReservationList(filtered);
}


/**
 * 11. RENDER DETAIL LIST (TAMPILAN KARTU DATA)
 */
function updateReservationList(reservations) {
    const container = document.getElementById('reservation-detail-list');
    if(!container) return;
    
    // Kondisi Kosong
    if (!reservations || reservations.length === 0) {
        container.innerHTML = `
        <div style="grid-column:1/-1; text-align:center; padding:40px 20px; color:var(--text-muted);">
            <i class="far fa-calendar-times fa-3x" style="margin-bottom:15px; opacity:0.3;"></i>
            <p>Tidak ada reservasi untuk tanggal ini.</p>
            <button class="btn-primary-gradient" onclick="showAddForm()" style="margin-top:10px; width:auto;">
                <i class="fas fa-plus"></i> Tambah Baru
            </button>
        </div>`; 
        return;
    }
    
    // --- LOGIKA SORTING ---
    const sortedRes = [...reservations].sort((a,b) => {
        if (currentSortMode === 'tempat') {
            return (a.tempat || '').localeCompare(b.tempat || '');
        } else if (currentSortMode === 'nama') {
            return (a.nama || '').localeCompare(b.nama || '');
        } else {
            // Default: Jam (Pagi -> Malam)
            return (a.jam || '').localeCompare(b.jam || '');
        }
    });
    
    container.innerHTML = sortedRes.map(r => {
        // Render Detail Menu
        let menuItemsHtml = "<small style='color:#ccc; font-style:italic;'>Tidak ada menu</small>";
        
        if (Array.isArray(r.menus) && r.menus.length > 0) {
            menuItemsHtml = r.menus.map(item => {
                // Ambil detail isi paket dari Data Master
                const details = detailMenu[item.name] || [];
                const detailStr = details.length > 0 
                    ? `<div style="font-size:0.75rem; color:#64748b; margin-top:2px; padding-left:5px; border-left:2px solid #e2e8f0; line-height:1.2;">${escapeHtml(details.join(', '))}</div>` 
                    : '';
                return `<div style="margin-bottom:8px;"><div style="font-weight:600; color:var(--text-main);">${escapeHtml(item.quantity)}x ${escapeHtml(item.name)}</div>${detailStr}</div>`;
            }).join('');
        } else if (r.menu) { 
            // Support data legacy
            menuItemsHtml = `<div>${escapeHtml(r.menu)}</div>`;
        }

        // Status DP Badge
        const dpInfo = r.dp > 0 
            ? `<span class="pill" style="background:#dcfce7; color:#166534; border:1px solid #bbf7d0;"><i class="fas fa-check"></i> DP: Rp${formatRupiah(r.dp)}</span>` 
            : `<span class="pill" style="background:#fee2e2; color:#991b1b; border:1px solid #fecaca;"><i class="fas fa-exclamation-circle"></i> Tanpa DP</span>`;
        
        // Tombol Thanks (Disabled jika sudah dikirim)
        let thanksBtn = r.thankYouSent 
            ? `<button class="btn-icon" disabled style="background:#f1f5f9; color:#94a3b8; cursor:default;" title="Sudah dikirim"><i class="fas fa-check-double"></i></button>`
            : `<button class="btn-icon info" id="thank-btn-${escapeHtml(r.id)}" onclick="sendThankYouMessage('${escapeForJsAttr(r.id)}')" title="Kirim Ucapan"><i class="fas fa-gift"></i></button>`;

        return `
        <div class="reservation-item glass-card" style="margin:0; padding:20px; border-left:4px solid ${r.status === 'batal' ? '#ef4444' : r.status === 'hadir' ? '#3b82f6' : 'var(--primary)'}; margin-bottom:15px; ${r.status === 'batal' ? 'opacity:.65;' : ''}">
            <div style="border-bottom:1px solid rgba(0,0,0,0.05); padding-bottom:10px; margin-bottom:10px;">
                <div style="display:flex; justify-content:space-between; align-items:start; margin-bottom:5px;">
                    <h4 style="margin:0; color:var(--text-main); font-size:1.1rem;">${escapeHtml(r.nama)}${r.status === 'batal' ? ' <span class="pill" style="background:#fee2e2;color:#991b1b;">Batal</span>' : r.status === 'hadir' ? ' <span class="pill" style="background:#dbeafe;color:#1e40af;">Hadir</span>' : ''}</h4>
                    ${dpInfo}
                </div>
                <div style="font-size:0.9rem; color:var(--text-muted); display:flex; gap:15px; flex-wrap:wrap;">
                    <span><i class="far fa-clock" style="color:var(--primary);"></i> ${escapeHtml(r.jam)}</span>
                    <span><i class="fas fa-map-marker-alt" style="color:var(--primary);"></i> ${escapeHtml(r.tempat)}</span>
                    <span><i class="fas fa-users" style="color:var(--primary);"></i> <b>${escapeHtml(r.jumlah)}</b> Pax</span>
                </div>
                ${r.nomorHp ? `<div style="font-size:0.85rem; color:#666; margin-top:5px;"><i class="fas fa-phone"></i> ${escapeHtml(r.nomorHp)}</div>` : ''}
            </div>
            
            <div class="menu-detail" style="background:rgba(255,255,255,0.5); padding:10px; border-radius:10px; border-left:3px solid var(--accent); margin-bottom:10px;">
                <div style="font-size:0.75rem; font-weight:700; text-transform:uppercase; color:var(--accent); margin-bottom:5px;">Pesanan:</div>
                <div style="padding-left:5px; font-size:0.9rem;">${menuItemsHtml}</div>
            </div>
            
            ${r.tambahan ? `<div style="font-size:0.85rem; color:#d97706; margin-top:8px; background:#fffbeb; padding:8px; border-radius:8px; border:1px dashed #fcd34d;"><i class="fas fa-comment-dots"></i> <b>Note:</b> ${escapeHtml(r.tambahan)}</div>` : ''}
            
            <div class="item-actions" style="display:flex; gap:10px; margin-top:15px; flex-wrap:wrap; border-top:1px solid rgba(0,0,0,0.05); padding-top:12px;">
                ${r.nomorHp ? `<button class="btn-icon whatsapp" onclick="contactPersonal('${escapeForJsAttr(r.id)}')" title="Chat WA"><i class="fab fa-whatsapp"></i></button>` : ''}
                ${thanksBtn}
                <select class="glass-input" style="width:auto; padding:6px 10px; min-height:0;" aria-label="Status reservasi" onchange="setReservationStatus('${escapeForJsAttr(r.id)}', this.value)"><option value="konfirmasi" ${(!r.status || r.status === 'konfirmasi') ? 'selected' : ''}>Terkonfirmasi</option><option value="hadir" ${r.status === 'hadir' ? 'selected' : ''}>Hadir</option><option value="batal" ${r.status === 'batal' ? 'selected' : ''}>Batal</option></select>
                <div style="flex:1;"></div> 
                <button class="btn-icon" style="background:var(--text-muted); color:white;" onclick="editReservasi('${escapeForJsAttr(r.id)}')" title="Edit"><i class="fas fa-edit"></i></button>
                <button class="btn-icon danger" onclick="hapusReservasi('${escapeForJsAttr(r.id)}')" title="Hapus"><i class="fas fa-trash"></i></button>
            </div>
        </div>`;
    }).join('');
}


/**
 * 12. LOGIKA FORM TAMBAH (ADD)
 */
function showAddForm() {
    const form = document.getElementById('reservation-form');
    if (!form) return;

    // Reset Form
    form.reset();
    document.querySelectorAll('.err-msg').forEach(el => el.textContent = '');
    document.querySelectorAll('.glass-input').forEach(el => el.style.borderColor = '');
    
    // Set Tanggal Default (Sesuai tanggal yang sedang dibuka di kalender)
    const dateInput = document.getElementById('inputDate');
    if (tanggalDipilih) {
        dateInput.value = `${currentYear}-${tanggalDipilih}`;
    } else {
        const now = new Date();
        dateInput.value = localDateStr(now);
    }

    // Populate Lokasi
    populateLocationDropdown(form.querySelector('#tempat'));
    updateCapacityInfo('reservation-form');
    
    // Reset Baris Menu
    const menuContainer = document.getElementById('selected-menus-container');
    menuContainer.innerHTML = '';
    addMenuSelectionRow('reservation-form');
    
    document.getElementById('addFormPopup').style.display = 'block';
    overlay.style.display = 'block';
}


/**
 * 13. LOGIKA FORM EDIT (DINAMIS)
 */
function editReservasi(id) {
  // Cari data di cache global
  let res = null;
  for (const dateKey in dataReservasi) {
      const found = dataReservasi[dateKey].find(r => r.id === id);
      if (found) { res = found; break; }
  }

  if (!res) { showToast("Data tidak ditemukan.", "error"); return; }
  
  const formContainer = document.getElementById('editFormPopup');
  
  // Inject HTML Form Edit
  formContainer.innerHTML = `
    <div class="popup-header" style="padding: 20px 25px; background: linear-gradient(135deg, var(--text-main), #475569); color: white; display:flex; justify-content:space-between; align-items:center;">
        <h3 style="margin:0;"><i class="fas fa-edit"></i> Edit Data</h3>
        <button class="close-popup-btn" onclick="closePopup('editFormPopup')" style="background:none; border:none; color:white; font-size:1.5rem; cursor:pointer;">&times;</button>
    </div>
    <form id="edit-reservation-form" style="padding:25px;">
      <input type="hidden" id="editReservationId" value="${escapeHtml(res.id)}" />
      
      <div class="form-group">
          <label>Tanggal</label>
          <input type="date" id="editDate" class="glass-input" value="${escapeHtml(res.date)}" readonly style="background:#f1f5f9; color:#64748b; cursor:not-allowed;" />
          <small style="color:#94a3b8; font-size:0.8rem;">*Tanggal tidak bisa diubah (Hapus & buat baru jika perlu).</small>
      </div>

      <div class="form-group"><label>Nama</label><input type="text" id="nama" class="glass-input" value="${escapeHtml(res.nama || '')}" required /><span class="err-msg" id="nama-error"></span></div>
      <div class="form-row">
          <div class="form-group"><label>No. HP</label><input type="tel" id="nomorHp" class="glass-input" value="${escapeHtml(res.nomorHp)}" /><span class="err-msg" id="nomorHp-error"></span></div>
          <div class="form-group"><label>Jam</label><input type="time" id="jam" class="glass-input" value="${escapeHtml(res.jam)}" required /><span class="err-msg" id="jam-error"></span></div>
      </div>
      <div class="form-row">
          <div class="form-group"><label>Jml Org</label><input type="number" id="jumlah" class="glass-input" value="${escapeHtml(res.jumlah)}" min="1" required /><span class="err-msg" id="jumlah-error"></span></div>
          <div class="form-group">
              <label>Tempat</label>
              <select id="tempat" class="glass-input" required onchange="updateCapacityInfo('edit-reservation-form')"></select>
              <small id="capacity-info" style="color:var(--primary); font-size:0.8rem;"></small>
              <span class="err-msg" id="tempat-error"></span>
          </div>
      </div>
      
      <div style="background:rgba(255,255,255,0.5); padding:15px; border-radius:12px; border:1px dashed var(--accent); margin-bottom:15px;">
          <div class="form-row">
              <div class="form-group"><label>Nominal DP</label><input type="number" id="dp" class="glass-input" value="${escapeHtml(res.dp || 0)}" min="0" /></div>
              <div class="form-group"><label>Via Pembayaran</label>
                <select id="tipeDp" class="glass-input">
                    <option value="">- Tanpa DP -</option><option value="Cash">Cash</option><option value="QRIS">QRIS</option>
                    <option value="Transfer BCA">Transfer BCA</option><option value="Transfer Mandiri">Transfer Mandiri</option><option value="Transfer BRI">Transfer BRI</option>
                </select>
              </div>
          </div>
      </div>
      
      <div class="form-group">
          <label>Menu Pesanan</label>
          <div id="selected-menus-container"></div>
          <button type="button" class="btn-dashed" onclick="addMenuSelectionRow('edit-reservation-form')" style="width:100%; border:2px dashed #ccc; background:transparent; padding:8px; border-radius:8px; cursor:pointer;">+ Tambah Menu</button>
      </div>
      <div class="form-group"><label>Catatan</label><textarea id="tambahan" class="glass-input" rows="2">${escapeHtml(res.tambahan || '')}</textarea></div>
      
      <div class="popup-foot" style="text-align:right; margin-top:20px;">
        <button type="button" class="btn-primary-gradient" onclick="simpanPerubahanReservasi()">Simpan Perubahan</button>
      </div>
    </form>`;
  
  const editFormEl = document.getElementById('edit-reservation-form');
  
  // Set Nilai Dropdown
  editFormEl.querySelector('#tipeDp').value = res.tipeDp || '';
  populateLocationDropdown(editFormEl.querySelector('#tempat'), res.tempat);
  updateCapacityInfo('edit-reservation-form');
  
  // Set Menu
  const menuContainer = editFormEl.querySelector('#selected-menus-container');
  menuContainer.innerHTML = ''; 
  if (Array.isArray(res.menus) && res.menus.length > 0) {
    res.menus.forEach(item => addMenuSelectionRow('edit-reservation-form', item.name, item.quantity, item.price));
  } else if (res.menu) {
    addMenuSelectionRow('edit-reservation-form', res.menu, 1);
  } else {
    addMenuSelectionRow('edit-reservation-form');
  }
  
  formContainer.style.display = 'block'; 
  overlay.style.display = 'block';
}


/**
 * 14. OPERASI DATABASE (CRUD)
 */
async function simpanReservasi() {
  const formData = await validateAndGetFormData('reservation-form');
  if (!formData) return;
  
  const dateInput = document.getElementById('inputDate').value;
  if (!dateInput) return showToast("Tanggal wajib diisi!", "error");
  if (!(await confirmCapacity(dateInput, formData.tempat, formData.jumlah))) return;
  
  showLoader();
  try {
    const payload = { ...formData, date: dateInput, createdAt: firebase.firestore.FieldValue.serverTimestamp(), thankYouSent: false };
    await db.collection('reservations').add(payload);
    showToast("Reservasi berhasil disimpan!", "success");
    closePopup('addFormPopup'); 
  } catch (e) { console.error(e); showToast("Gagal menyimpan data.", "error"); } 
  finally { hideLoader(); }
}

async function simpanPerubahanReservasi() {
  const id = document.getElementById('editReservationId').value;
  if (!id) return;
  const formData = await validateAndGetFormData('edit-reservation-form');
  if (!formData) return;
  
  const orig = findReservationById(id);
  if (orig && !(await confirmCapacity(orig.date, formData.tempat, formData.jumlah, id))) return;
  showLoader();
  try {
    // Total tersimpan (orderTotal) jadi basi bila menu berubah -> hapus agar dihitung ulang dari item
    const before = findReservationById(id);
    const sig = ms => JSON.stringify((ms || []).map(m => [m.name, m.quantity, typeof m.price === 'number' ? m.price : null]));
    if (before && typeof before.orderTotal === 'number' && sig(before.menus) !== sig(formData.menus)) {
      formData.orderTotal = firebase.firestore.FieldValue.delete();
    }
    await db.collection('reservations').doc(id).update(formData);
    showToast("Perubahan berhasil disimpan.", "success");
    closePopup('editFormPopup');
  } catch (e) { console.error(e); showToast("Gagal mengupdate data.", "error"); } 
  finally { hideLoader(); }
}

async function hapusReservasi(id) {
  const result = await Swal.fire({
      title: 'Hapus Data?', text: "Data akan dihapus permanen.", icon: 'warning',
      showCancelButton: true, confirmButtonColor: '#ef4444', cancelButtonColor: '#94a3b8',
      confirmButtonText: 'Ya, Hapus'
  });

  if (result.isConfirmed) {
      showLoader();
      try { 
          const snapHapus = await db.collection('reservations').doc(id).get();
          await db.collection('reservations').doc(id).delete(); 
          catatAudit('hapus', 'reservations', id, snapHapus.exists ? snapHapus.data() : null, null);
          showToast("Data telah dihapus.", "success"); 
          closePopup('editFormPopup'); 
      } catch (e) { console.error(e); showToast("Gagal menghapus data.", "error"); } 
      finally { hideLoader(); }
  }
}


/**
 * 15. VALIDASI & FORM HELPER
 */
async function validateAndGetFormData(formId) {
    const form = document.getElementById(formId);
    let isValid = true;
    
    const setError = (elementId, message) => { 
        const errEl = form.querySelector(`#${elementId}-error`);
        if(errEl) errEl.textContent = message; 
        const inputEl = form.querySelector(`#${elementId}`);
        if(inputEl) inputEl.style.borderColor = 'var(--danger)';
        isValid = false; 
    };

    form.querySelectorAll('.err-msg').forEach(el => el.textContent = '');
    form.querySelectorAll('.glass-input').forEach(el => el.style.borderColor = '');

    const nama = form.querySelector('#nama').value.trim();
    if(!nama) setError('nama', 'Wajib diisi');

    const jam = form.querySelector('#jam').value;
    if(!jam) setError('jam', 'Wajib diisi');

    const jumlah = parseInt(form.querySelector('#jumlah').value);
    const tempat = form.querySelector('#tempat').value;

    if(isNaN(jumlah) || jumlah < 1) setError('jumlah', 'Min 1 orang');
    
    // Validasi Kapasitas
    if(!tempat) {
        setError('tempat', 'Pilih tempat');
    } else {
        const locationKey = Object.keys(locationsData).find(k => locationsData[k].name === tempat);
        if(locationKey) {
            const cap = locationsData[locationKey].capacity;
            if (jumlah > cap) {
                setError('jumlah', `Max: ${cap} org`);
                showToast(`Kapasitas ${tempat} hanya ${cap} orang.`, 'error');
            }
        }
    }

    const hpRaw = form.querySelector('#nomorHp').value.trim();
    const hpEl = form.querySelector('#nomorHp');
    if (hpRaw && hpRaw !== hpEl.defaultValue && !isValidPhone(hpRaw)) setError('nomorHp', 'Nomor HP tidak valid');

    const menus = [];
    form.querySelectorAll('.menu-selection-row').forEach(row => {
        const mName = row.querySelector('select').value;
        const mQty = parseInt(row.querySelector('input').value);
        if(mName && !isNaN(mQty) && mQty > 0) {
            const item = { name: mName, quantity: mQty };
            if (row.dataset.price !== undefined) item.price = Number(row.dataset.price);
            menus.push(item);
        }
    });

    if(!isValid) return null;

    return {
        nama, jam, jumlah, tempat, menus, 
        nomorHp: cleanPhoneNumber(form.querySelector('#nomorHp').value),
        dp: parseInt(form.querySelector('#dp').value) || 0,
        tipeDp: form.querySelector('#tipeDp').value,
        tambahan: form.querySelector('#tambahan').value.trim()
    };
}

function addMenuSelectionRow(formId, defaultName='', defaultQty=1, defaultPrice) {
  const container = document.querySelector(`#${formId} #selected-menus-container`);
  if (!container) return;
  const div = document.createElement('div');
  div.className = 'menu-selection-row';
  div.style.cssText = 'display:flex; gap:10px; margin-bottom:10px;';
  
  // Menu yang tidak ada di master (mis. kustom dari aplikasi lain) tetap harus bisa dipilih agar tidak hilang saat edit
  const names = Object.keys(detailMenu);
  if (defaultName && !detailMenu[defaultName]) names.push(defaultName);
  const optionsHtml = names.sort().map(name => {
      const selected = name === defaultName ? 'selected' : '';
      return `<option value="${escapeHtml(name)}" ${selected}>${escapeHtml(name)}</option>`;
  }).join('');

  if (typeof defaultPrice === 'number') { div.dataset.price = String(defaultPrice); div.dataset.origName = defaultName; }
  div.innerHTML = `
    <select class="glass-input" style="flex:2;" onchange="if(this.parentElement.dataset.origName !== this.value) delete this.parentElement.dataset.price"><option value="">-- Pilih Menu --</option>${optionsHtml}</select>
    <input type="number" class="glass-input" style="flex:1; text-align:center;" value="${defaultQty}" min="1" placeholder="Qty">
    <button type="button" class="btn-del" onclick="this.parentElement.remove()" title="Hapus"><i class="fas fa-trash"></i></button>`;
  container.appendChild(div);
}

function populateLocationDropdown(selectElement, defaultValue='') {
    if(!selectElement) return;
    selectElement.innerHTML = '<option value="">-- Pilih Lokasi --</option>';
    const sortedLocs = Object.values(locationsData).sort((a,b) => a.name.localeCompare(b.name));
    sortedLocs.forEach(loc => {
        const selected = loc.name === defaultValue ? 'selected' : '';
        selectElement.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(loc.name)}" ${selected}>${escapeHtml(loc.name)} (Kap: ${escapeHtml(loc.capacity)})</option>`);
    });
}

function updateCapacityInfo(formId) {
    const form = document.getElementById(formId);
    const val = form.querySelector('#tempat').value;
    const infoSpan = form.querySelector('#capacity-info');
    const locKey = Object.keys(locationsData).find(k => locationsData[k].name === val);
    if (locKey) {
        infoSpan.innerHTML = `<i class="fas fa-info-circle"></i> Max: <b>${escapeHtml(locationsData[locKey].capacity)} orang</b>`;
    } else {
        infoSpan.textContent = '';
    }
}
// ============================================================================
// FILE: app.js
// BAGIAN 5: DATA MASTER, BROADCAST, ANALISIS, PRINT & UTILITIES
// ============================================================================

/**
 * 16. MANAJEMEN DATA MASTER (MENU & LOKASI)
 */
function showMenuManagement() {
    const popup = document.getElementById('menuManagementPopup');
    popup.innerHTML = `
      <div class="popup-header" style="padding: 20px; background: var(--primary); color: white; display: flex; justify-content: space-between;">
          <h3 style="margin:0;"><i class="fas fa-utensils"></i> Kelola Menu & Harga</h3>
          <button class="close-popup-btn" onclick="closePopup('menuManagementPopup')" style="background:none; border:none; color:white; font-size:1.5rem;">&times;</button>
      </div>
      <div class="popup-content" style="padding:20px;">
          <div style="background:rgba(255,255,255,0.5); padding:15px; border-radius:12px; margin-bottom:20px; border:1px solid rgba(0,0,0,0.05);">
              <h4 style="margin-top:0; color:var(--text-main); margin-bottom:10px;">Tambah Menu Baru</h4>
              <div style="display:grid; grid-template-columns: 2fr 1fr; gap:10px; margin-bottom:10px;">
                 <input type="text" id="newMenuName" class="glass-input" placeholder="Nama Menu (Cth: Paket G)">
                 <input type="number" id="newMenuPrice" class="glass-input" placeholder="Harga (Rp)">
              </div>
              <textarea id="newMenuDetails" class="glass-input" placeholder="Rincian isi menu..." style="min-height:80px;"></textarea>
              <button class="btn-primary-gradient full-width" onclick="addNewMenu()" style="margin-top:10px;"><i class="fas fa-plus-circle"></i> Simpan Menu</button>
          </div>
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
            <h4 style="margin:0;">Daftar Menu Aktif</h4>
            <small style="color:#666;">Total: ${Object.keys(detailMenu).length}</small>
          </div>
          <div id="manage-menu-list" style="max-height:300px; overflow-y:auto; border:1px solid rgba(0,0,0,0.05); border-radius:12px; background:white;"></div>
      </div>`;
    renderManageMenuList();
    popup.style.display = 'block'; overlay.style.display = 'block';
}

function renderManageMenuList() {
    const listEl = document.getElementById('manage-menu-list');
    if(!listEl) return;
    listEl.innerHTML = Object.keys(detailMenu).sort().map(name => {
        const price = menuPrices[name] ? parseInt(menuPrices[name]) : 0;
        return `<div class="menu-item" style="padding:12px 15px; border-bottom:1px solid #f1f5f9; display:flex; justify-content:space-between; align-items:center;">
            <div style="flex:1;"><div style="font-weight:600; color:var(--text-main);">${escapeHtml(name)}</div><div style="font-size:0.85rem; color:var(--success); font-weight:600;">Rp ${formatRupiah(price)}</div><div style="font-size:0.8rem; color:#888;">${escapeHtml(detailMenu[name].join(', '))}</div></div>
            <div style="display:flex; gap:6px;">
                <button class="btn-edit-sm" onclick="openEditMenuPopup('${escapeForJsAttr(name)}')" title="Edit Menu"><i class="fas fa-pencil-alt"></i></button>
                <button class="btn-del" onclick="deleteMenu('${escapeForJsAttr(name)}')" title="Hapus Menu"><i class="fas fa-trash"></i></button>
            </div>
        </div>`;
    }).join('');
}

async function addNewMenu() {
    const name = document.getElementById('newMenuName').value.trim();
    const price = parseInt(document.getElementById('newMenuPrice').value);
    const details = document.getElementById('newMenuDetails').value.split(',').map(s => s.trim()).filter(Boolean);
    if(!name) return showToast("Nama menu wajib diisi", "error");
    if(detailMenu[name]) return showToast("Menu sudah ada", "error");
    
    showLoader();
    try {
        await db.collection('menus').doc(name).set({ details, price: isNaN(price) ? 0 : price });
        showToast("Menu ditambahkan", "success");
        await loadMenus(); renderManageMenuList();
        document.getElementById('newMenuName').value = '';
        document.getElementById('newMenuPrice').value = '';
        document.getElementById('newMenuDetails').value = '';
    } catch(e) { showToast("Gagal menambah menu", "error"); } finally { hideLoader(); }
}

async function deleteMenu(name) {
    if (!(await confirmDialog("Hapus menu?", `Menu "${name}" akan dihapus. Reservasi lama tetap menyimpan namanya.`, "Ya, hapus"))) return;
    showLoader();
    try {
        await db.collection('menus').doc(name).delete();
        showToast("Menu dihapus", "success");
        await loadMenus(); renderManageMenuList();
    } catch(e) { showToast("Gagal hapus", "error"); } finally { hideLoader(); }
}

// Sama persis pola/perilaku dengan openEditMenuPopup+saveEditedMenu di
// upgradeV2.html, supaya kedua aplikasi konsisten -- termasuk cara nama
// menu diganti (hapus doc lama, buat doc baru, karena nama menu = ID
// dokumen di Firestore).
function openEditMenuPopup(name) {
    const popup = document.getElementById('menuManagementPopup');
    const currentPrice = menuPrices[name] ? parseInt(menuPrices[name]) : 0;
    const currentDetails = (detailMenu[name] || []).join(', ');

    popup.innerHTML = `
      <div class="popup-header" style="padding: 20px; background: var(--primary); color: white; display: flex; justify-content: space-between;">
          <h3 style="margin:0;"><i class="fas fa-pencil-alt"></i> Edit Menu</h3>
          <button class="close-popup-btn" onclick="closePopup('menuManagementPopup')" style="background:none; border:none; color:white; font-size:1.5rem;">&times;</button>
      </div>
      <div class="popup-content" style="padding:20px;">
          <div style="background:#fff7ed; border:1px solid #fcd34d; border-radius:8px; padding:8px 12px; margin-bottom:14px; font-size:0.78rem; color:#92400e;">
              <i class="fas fa-triangle-exclamation"></i> Mengubah nama menu TIDAK memperbarui reservasi lama yang sudah memakai nama lama -- reservasi tersebut tetap menyimpan nama lamanya.
          </div>
          <label style="display:block; margin-bottom:10px; font-size:0.85rem; font-weight:600; color:var(--text-main);">Nama Menu
              <input type="text" id="editingMenuName" class="glass-input" value="${escapeHtml(name)}" style="margin-top:4px;">
          </label>
          <label style="display:block; margin-bottom:10px; font-size:0.85rem; font-weight:600; color:var(--text-main);">Harga (Rp)
              <input type="number" id="editingMenuPrice" class="glass-input" value="${currentPrice}" style="margin-top:4px;">
          </label>
          <label style="display:block; margin-bottom:10px; font-size:0.85rem; font-weight:600; color:var(--text-main);">Rincian isi menu (pisahkan koma)
              <textarea id="editingMenuDetails" class="glass-input" style="margin-top:4px; min-height:80px;">${escapeHtml(currentDetails)}</textarea>
          </label>
          <div style="display:flex; gap:10px; margin-top:10px;">
              <button class="btn-primary-gradient full-width" onclick="saveEditedMenu('${escapeForJsAttr(name)}')"><i class="fas fa-save"></i> Simpan</button>
              <button class="glass-input" style="cursor:pointer;" onclick="showMenuManagement()">Batal</button>
          </div>
      </div>`;
}

async function saveEditedMenu(originalName) {
    const newName = document.getElementById('editingMenuName').value.trim();
    const newPriceVal = document.getElementById('editingMenuPrice').value;
    const newDetails = document.getElementById('editingMenuDetails').value.split(',').map(s => s.trim()).filter(Boolean);

    if (!newName) { showToast("Nama menu tidak boleh kosong", "error"); return; }
    const newPrice = newPriceVal ? parseInt(newPriceVal) : 0;

    showLoader();
    try {
        if (originalName !== newName) {
            if (detailMenu[newName]) {
                showToast("Nama menu sudah digunakan", "error");
                hideLoader();
                return;
            }
            await db.collection('menus').doc(originalName).delete();
        }
        await db.collection('menus').doc(newName).set({ details: newDetails, price: newPrice });
        showToast(`Menu "${newName}" berhasil diperbarui`, "success");
        await loadMenus();
        showMenuManagement();
    } catch (e) {
        showToast("Gagal menyimpan perubahan menu", "error");
    } finally {
        hideLoader();
    }
}

function showLocationManagement() {
    const popup = document.getElementById('locationManagementPopup');
    popup.innerHTML = `
      <div class="popup-header" style="padding: 20px; background: var(--primary); color: white; display: flex; justify-content: space-between;">
          <h3 style="margin:0;"><i class="fas fa-map-marker-alt"></i> Kelola Tempat</h3>
          <button class="close-popup-btn" onclick="closePopup('locationManagementPopup')" style="background:none; border:none; color:white; font-size:1.5rem;">&times;</button>
      </div>
      <div class="popup-content" style="padding:20px;">
          <div style="background:rgba(255,255,255,0.5); padding:15px; border-radius:12px; margin-bottom:20px; border:1px solid rgba(0,0,0,0.05);">
              <h4 style="margin-top:0; color:var(--text-main); margin-bottom:10px;">Tambah Tempat Baru</h4>
              <div style="display:grid; grid-template-columns: 2fr 1fr; gap:10px;">
                 <input type="text" id="newLocName" class="glass-input" placeholder="Nama Tempat">
                 <input type="number" id="newLocCap" class="glass-input" placeholder="Kapasitas">
              </div>
              <button class="btn-primary-gradient full-width" onclick="addNewLocation()" style="margin-top:10px;"><i class="fas fa-plus-circle"></i> Tambah Tempat</button>
          </div>
          <h4 style="margin:0 0 10px 0;">Daftar Tempat</h4>
          <div id="manage-loc-list" style="max-height:300px; overflow-y:auto; border:1px solid rgba(0,0,0,0.05); border-radius:12px; background:white;"></div>
      </div>`;
    renderManageLocList();
    popup.style.display = 'block'; overlay.style.display = 'block';
}

function renderManageLocList() {
    const listEl = document.getElementById('manage-loc-list');
    if(!listEl) return;
    listEl.innerHTML = Object.entries(locationsData).sort(([,a], [,b]) => a.name.localeCompare(b.name)).map(([docId, data]) => `
        <div class="menu-item" style="padding:12px 15px; border-bottom:1px solid #f1f5f9; display:flex; justify-content:space-between; align-items:center;">
            <div style="flex:1;"><div style="font-weight:600; color:var(--text-main);">${escapeHtml(data.name)}</div><small style="color:#666;">Kapasitas Max: ${escapeHtml(data.capacity)} orang</small></div>
            <button class="btn-del" onclick="deleteLocation('${escapeForJsAttr(docId)}')" title="Hapus Tempat"><i class="fas fa-trash"></i></button>
        </div>`
    ).join('');
}

async function addNewLocation() {
    const name = document.getElementById('newLocName').value.trim();
    const cap = parseInt(document.getElementById('newLocCap').value);
    if(!name || isNaN(cap) || cap < 1) return showToast("Data tidak valid", "error");
    const id = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
    if(locationsData[id]) return showToast("Lokasi sudah ada", "error");
    
    showLoader();
    try {
        await db.collection('locations').doc(id).set({ name, capacity: cap });
        showToast("Lokasi ditambahkan", "success");
        await loadLocations(); renderManageLocList();
        document.getElementById('newLocName').value = '';
        document.getElementById('newLocCap').value = '';
    } catch(e) { showToast("Gagal tambah lokasi", "error"); } finally { hideLoader(); }
}

async function deleteLocation(docId) {
    if (!(await confirmDialog("Hapus tempat?", "Tempat ini akan dihapus dari daftar.", "Ya, hapus"))) return;
    showLoader();
    try {
        await db.collection('locations').doc(docId).delete();
        showToast("Lokasi dihapus", "success");
        await loadLocations(); renderManageLocList();
    } catch(e) { showToast("Gagal hapus", "error"); } finally { hideLoader(); }
}


/**
 * 17. SISTEM BROADCAST WHATSAPP
 */
function showBroadcastMain() { 
    const savedMsg = localStorage.getItem(BROADCAST_MESSAGE_KEY);
    if (!savedMsg) {
        showBroadcastSettings(); 
    } else {
        showBroadcastList();
    }
}

function showBroadcastSettings() {
    closePopup('broadcastListPopup');
    const popup = document.getElementById('broadcastSettingsPopup');
    document.getElementById('broadcastMessage').value = localStorage.getItem(BROADCAST_MESSAGE_KEY) || '';
    popup.style.display = 'block'; 
    overlay.style.display = 'block';
}

function saveBroadcastMessage() {
    const msg = document.getElementById('broadcastMessage').value;
    if (!msg.trim()) return showToast("Pesan kosong", "error");
    localStorage.setItem(BROADCAST_MESSAGE_KEY, msg);
    promoMessageCache = msg;
    showToast("Template tersimpan", "success");
    closePopup('broadcastSettingsPopup');
    showBroadcastList();
}

async function showBroadcastList() {
    const msg = localStorage.getItem(BROADCAST_MESSAGE_KEY);
    if (!msg) return showToast("Atur pesan dulu", "error");

    showLoader();
    try {
        const snap = await db.collection('reservations').orderBy('createdAt','desc').limit(500).get();
        const map = new Map();
        
        snap.forEach(d => {
            const data = d.data();
            if (data.nomorHp && isValidPhone(data.nomorHp)) {
                const clean = cleanPhoneNumber(data.nomorHp);
                if (!map.has(clean)) {
                    map.set(clean, { phone: clean, name: data.nama });
                }
            }
        });
        
        allCustomersCache = Array.from(map.values()).sort((a,b) => a.name.localeCompare(b.name));
        
        const popup = document.getElementById('broadcastListPopup');
        popup.innerHTML = `
            <div class="popup-header" style="padding: 20px; background:var(--primary); color:white; display:flex; justify-content:space-between;">
                <h3 style="margin:0;"><i class="fas fa-bullhorn"></i> Kirim Broadcast (${allCustomersCache.length})</h3>
                <button class="close-popup-btn" onclick="closePopup('broadcastListPopup')" style="background:none; border:none; color:white; font-size:1.5rem;">&times;</button>
            </div>
            <div class="popup-content" style="padding:20px;">
                <input type="text" id="broadcastSearch" class="glass-input" placeholder="Cari kontak..." oninput="filterBroadcastCustomers(this.value)" style="margin-bottom:15px;">
                <div id="broadcast-customer-list" style="max-height:400px; overflow-y:auto; border:1px solid #eee; border-radius:12px;"></div>
                <div style="margin-top:15px; text-align:right;">
                    <button class="btn-icon" style="background:var(--text-muted); color:white; width:auto; padding:8px 15px;" onclick="showBroadcastSettings()">Edit Pesan</button>
                </div>
            </div>`;
        
        renderBroadcastList(allCustomersCache);
        popup.style.display = 'block'; overlay.style.display = 'block';
    } catch (e) { console.error(e); } finally { hideLoader(); }
}

function renderBroadcastList(arr) {
    const container = document.getElementById('broadcast-customer-list');
    if (!container) return;
    if (arr.length === 0) { container.innerHTML = '<p style="padding:20px; text-align:center;">Kosong.</p>'; return; }

    container.innerHTML = arr.map(c => `
        <div class="menu-item" style="padding:10px; display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #f1f5f9;">
            <div style="flex:1;"><div style="font-weight:600;">${escapeHtml(c.name)}</div><small class="text-muted">${escapeHtml(c.phone)}</small></div>
            <button class="btn-icon whatsapp" onclick="sendPromo('${escapeForJsAttr(c.phone)}', this)"><i class="fab fa-whatsapp"></i></button>
        </div>
    `).join('');
}

function filterBroadcastCustomers(q) {
    const query = q.toLowerCase();
    const filtered = allCustomersCache.filter(c => c.name.toLowerCase().includes(query) || c.phone.includes(query));
    renderBroadcastList(filtered);
}

function sendPromo(hp, btnEl) {
    const cust = allCustomersCache.find(c => c.phone === hp);
    const nm = cust ? cust.name : '';
    let msg = localStorage.getItem(BROADCAST_MESSAGE_KEY);
    msg = msg.replace(/\bkak\b/i, `Kak *${nm}*`); 
    window.open(`https://wa.me/${hp}?text=${encodeURIComponent(msg)}`, '_blank');
    if (btnEl) { btnEl.disabled = true; btnEl.style.opacity = 0.5; }
}


/**
 * 18. TOOLS: EXPORT DATA
 */
async function showExportDataPopup() {
    showLoader();
    try {
        const read = async name => (await db.collection(name).get()).docs.map(d => ({ id: d.id, ...d.data() }));
        const [reservations, requests, menus, locations] = await Promise.all([
            read('reservations'), read('reservation_requests'), read('menus'), read('locations')
        ]);
        const payload = { ver: "7.0", date: new Date().toISOString(),
            counts: { reservations: reservations.length, requests: requests.length, menus: menus.length, locations: locations.length },
            reservations, requests, menus, locations };
        window._backupJson = JSON.stringify(payload, null, 2);
        document.getElementById('export-data-output').value =
            'Backup lengkap siap: ' + reservations.length + ' reservasi, ' + requests.length + ' permintaan, ' +
            menus.length + ' menu, ' + locations.length + ' tempat.\nKlik "Unduh" untuk menyimpan file JSON.';
        document.getElementById('exportDataPopup').style.display = 'block'; overlay.style.display = 'block';
    } catch (e) { console.error(e); showToast("Gagal membuat backup.", "error"); }
    finally { hideLoader(); }
}

function downloadBackup() {
    if (!window._backupJson) return showToast("Belum ada data backup", "error");
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([window._backupJson], { type: 'application/json' }));
    a.download = 'backup-dolan-sawah-' + localDateStr() + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function copyExportCode() {
    if (!window._backupJson) return showToast("Belum ada data backup", "error");
    navigator.clipboard.writeText(window._backupJson).then(
        () => showToast("Tersalin ke clipboard!"),
        () => showToast("Gagal menyalin, gunakan Unduh.", "error"));
}


/**
 * 19. PRINT SYSTEM ADVANCED (FIXED: MENU DETAILS)
 */
function printData() {
    if (!tanggalDipilih) return showToast("Pilih tanggal dulu di Kalender!", "error");
    document.getElementById('printOptionsPopup').style.display = 'block'; overlay.style.display = 'block';
}

function executePrint() {
    const list = (dataReservasi[tanggalDipilih] || []).filter(isActive);
    if (list.length === 0) return showToast("Data kosong pada tanggal ini", "error");

    try {
        const format = document.querySelector('input[name="printFormat"]:checked').value;
        const rawSortBy = document.getElementById('print-sort-by').value;
        let sortBy = 'jam'; 
        if (rawSortBy === 'name') sortBy = 'nama';
        else if (rawSortBy === 'location') sortBy = 'tempat';

        const showMenu = document.getElementById('print-detail-menu').checked;
        const showKontak = document.getElementById('print-kontak').checked;
        const showDp = document.getElementById('print-dp').checked;
        const showNote = document.getElementById('print-tambahan').checked;
        const showHarga = document.getElementById('print-harga').checked;

        const sortedList = [...list].sort((a,b) => (a[sortBy] || '').toString().toLowerCase().localeCompare((b[sortBy] || '').toString().toLowerCase()));

        // Ringkasan harian -- selalu disertakan, terlepas dari toggle detail di
        // atas, supaya laporan selalu punya angka total yang bisa dipertanggung-
        // jawabkan (jumlah reservasi/pax selalu benar; DP terkumpul & estimasi
        // omset masing-masing ikut toggle showDp/showHarga karena keduanya
        // ANGKA UANG yang sama seperti kolom detailnya).
        const totalPax = sortedList.reduce((s, r) => s + (parseInt(r.jumlah) || 0), 0);
        const totalDp = sortedList.reduce((s, r) => s + (parseFloat(r.dp) || 0), 0);
        const totalOmset = sortedList.reduce((s, r) => s + getReservationOrderTotal(r), 0);
        const summaryHtml = `<div class="print-summary">
            <div class="print-summary-item"><span>Jumlah Reservasi</span><b>${sortedList.length}</b></div>
            <div class="print-summary-item"><span>Total Pax</span><b>${totalPax}</b></div>
            ${showDp ? `<div class="print-summary-item"><span>DP Terkumpul</span><b>Rp ${formatRupiah(totalDp)}</b></div>` : ''}
            ${showHarga ? `<div class="print-summary-item"><span>Estimasi Omset (sebelum PPN)</span><b>Rp ${formatRupiah(totalOmset)}</b></div>` : ''}
        </div>`;

        let contentHtml = '';

        // Tanggal laporan lengkap: "Sabtu, 6 Desember 2026" (tanggalDipilih = "MM-DD").
        const [pm, pd] = tanggalDipilih.split('-').map(Number);
        const pDate = new Date(currentYear, pm - 1, pd);
        const hariNama = ['Minggu','Senin','Selasa','Rabu','Kamis','Jumat','Sabtu'][pDate.getDay()];
        const tanggalPanjang = `${hariNama}, ${pd} ${monthNames[pm - 1]} ${currentYear}`;

        if (format === 'table') {
            const win = window.open('', '_blank');
            if (!win) return showToast("Pop-up diblokir browser.", "error");
            win.document.write(buildPrintTableHtml(sortedList, { showMenu, showKontak, showDp, showNote, showHarga, sortBy, tanggalPanjang, totalPax, totalDp, totalOmset }));
            win.document.close();
            printWhenImagesReady(win);
            closePopup('printOptionsPopup');
            return;
        }

        {
            contentHtml = summaryHtml + `<div class="print-grid">` + sortedList.map((r, i) => {
                let menuHtml = '';
                if (showMenu) {
                    if (r.menus && Array.isArray(r.menus) && r.menus.length > 0) {
                        const items = r.menus.map(m => {
                            const details = detailMenu[m.name] || [];
                            const detailStr = details.length > 0 ? `<div style="font-size:10px; color:#555; margin-left:15px; margin-top:2px;">- ${escapeHtml(details.join(', '))}</div>` : '';
                            const priceStr = showHarga ? (() => {
                                const price = (typeof m.price === 'number') ? m.price : (menuPrices[m.name] || 0);
                                return ` <span style="color:#666; font-weight:400;">(Rp ${formatRupiah(price)} x ${escapeHtml(m.quantity)})</span>`;
                            })() : '';
                            return `<div style="margin-bottom:4px;"><b>${escapeHtml(m.quantity)}x</b> ${escapeHtml(m.name)}${priceStr}${detailStr}</div>`;
                        }).join('');
                        menuHtml = `<div class="print-menu-box">${items}</div>`;
                    } else if (r.menu) {
                        menuHtml = `<div class="print-menu-box">${escapeHtml(r.menu)}</div>`;
                    }
                }
                return `
                <div class="print-card">
                    <div>
                        <div class="pc-head"><span class="pc-num">#${i+1}</span><span class="pc-time">${escapeHtml(r.jam)}</span></div>
                        <div class="pc-body"><div class="pc-name">${escapeHtml(r.nama)}</div>${showKontak&&r.nomorHp?`<div class="pc-meta">📞 ${escapeHtml(r.nomorHp)}</div>`:''}<div class="pc-meta-row"><span>👥 ${escapeHtml(r.jumlah)}</span><span>📍 ${escapeHtml(r.tempat)}</span></div>
                        ${menuHtml}
                        </div>
                    </div>
                    <div>${showHarga?`<div class="pc-total">Total: Rp ${formatRupiah(getReservationOrderTotal(r))}</div>`:''}
                         ${showDp?`<div class="pc-dp">${r.dp>0?`DP: ${formatRupiah(r.dp)}`:'BELUM DP'}</div>`:''}
                         ${showNote&&r.tambahan?`<div class="pc-note">${escapeHtml(r.tambahan)}</div>`:''}
                    </div>
                </div>`;
            }).join('') + `</div>`;
        }

        const win = window.open('', '_blank');
        if (!win) return showToast("Pop-up diblokir browser.", "error");
        
        win.document.write(`<html><head><title>Print - ${tanggalDipilih}</title>
            <style>
                body { font-family: sans-serif; padding: 20px; color: #000; }
                .print-table { width: 100%; border-collapse: collapse; font-size: 11px; }
                .print-table th, .print-table td { border: 1px solid #444; padding: 5px; }
                .print-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
                .print-card { border: 1px solid #000; padding: 10px; border-radius: 5px; height: 100%; display: flex; flex-direction: column; justify-content: space-between; }
                .pc-head { display:flex; justify-content:space-between; border-bottom:1px solid #ccc; font-weight:bold; margin-bottom:5px; }
                .pc-name { font-weight:bold; font-size:14px; } .pc-meta { font-size:11px; } .pc-meta-row { font-weight:bold; font-size:11px; display:flex; gap:10px; }
                .print-menu-box { background:#eee; padding:5px; font-size:10px; margin-top:5px; border:1px dashed #999; }
                .pc-dp { text-align:right; font-weight:bold; font-size:11px; border-top:1px solid #eee; margin-top:5px; }
                .pc-total { text-align:right; font-weight:bold; font-size:11px; }
                .pc-note { font-style:italic; font-size:10px; background:#ffc; }
                .print-summary { display:flex; gap:10px; flex-wrap:wrap; margin-bottom:16px; }
                .print-summary-item { flex:1; min-width:110px; border:1px solid #000; border-radius:5px; padding:8px 10px; text-align:center; }
                .print-summary-item span { display:block; font-size:9px; text-transform:uppercase; letter-spacing:0.05em; color:#555; }
                .print-summary-item b { display:block; font-size:14px; margin-top:2px; }
                @media print { .print-grid { grid-template-columns: 1fr 1fr; } }
            </style>
            </head><body>
            <h3 style="text-align:center; margin:0;">Laporan Dolan Sawah</h3><p style="text-align:center; margin:5px 0 20px 0; border-bottom:1px solid #000; padding-bottom:10px;">${tanggalPanjang}</p>
            ${contentHtml}
            </body></html>`);
        win.document.close();
        setTimeout(() => { win.focus(); win.print(); }, 500);
        closePopup('printOptionsPopup');
    } catch (err) { console.error(err); showToast("Kesalahan saat cetak.", "error"); }
}

/**
 * Cetak mode Tabel: lembar hitam-putih A4 untuk ditempel. Tabel satu baris per reservasi dengan kolom
 * terpisah (seperti tabel lama), kepala berlogo, kartu ringkasan berikon, grafik per jam & per tempat,
 * Rekap Dapur, hiasan motif sawah. Kertas otomatis mendatar bila kolomnya terlalu banyak.
 */
// Cetak setelah gambar (logo) selesai dimuat, paling lama 3 detik, supaya logo tidak kosong di kertas.
function printWhenImagesReady(win) {
    const t0 = Date.now();
    (function tunggu() {
        const imgs = Array.from(win.document.images || []);
        if (imgs.every(i => i.complete) || Date.now() - t0 > 3000) { win.focus(); win.print(); }
        else setTimeout(tunggu, 100);
    })();
}

function buildPrintTableHtml(list, o) {
    // Lembar tabel hitam-putih (v3): satu baris per reservasi, kolom terpisah seperti tabel lama
    // (No · Jam · Nama · Pax · Tempat · Menu · Total · DP · Catatan · Hadir), dibungkus kepala berlogo,
    // kartu ringkasan berikon, grafik di bawah tabel, Rekap Dapur, dan hiasan motif sawah.
    const esc = (v) => escapeHtml(v == null ? '' : String(v));
    const rp = (n) => 'Rp ' + formatRupiah(n || 0);
    const now = new Date();
    const dicetak = `${now.getDate()} ${monthNames[now.getMonth()]} ${now.getFullYear()}, ${String(now.getHours()).padStart(2, '0')}.${String(now.getMinutes()).padStart(2, '0')}`;
    const pax = (r) => parseInt(r.jumlah) || 0;
    const jamH = (r) => { const h = parseInt(String(r.jam || '').split(/[.:]/)[0], 10); return isNaN(h) ? null : h; };
    const ROMBONGAN = 20;

    // ---------- Ikon garis (SVG) ----------
    const I = {
        cal: `<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>`,
        ppl: `<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.6 2.7-6 6-6s6 2.4 6 6"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.2c2.9.2 5 2.4 5 5.8"/></svg>`,
        usr: `<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.6"/><path d="M5 20c0-4 3.1-6.5 7-6.5s7 2.5 7 6.5"/></svg>`,
        clk: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/></svg>`,
        hash: `<svg viewBox="0 0 24 24"><path d="M9 4L7 20M17 4l-2 16M4 9h16M3 15h16"/></svg>`,
        wal: `<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="14" rx="2"/><path d="M3 10h18"/><circle cx="16.5" cy="15" r="1.3"/></svg>`,
        chart: `<svg viewBox="0 0 24 24"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>`,
        pin: `<svg viewBox="0 0 24 24"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0114 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>`,
        pot: `<svg viewBox="0 0 24 24"><path d="M4 11h16v3a6 6 0 01-6 6h-4a6 6 0 01-6-6z"/><path d="M2 11h20M9 4c0 2 2 2 2 4M14 4c0 2 2 2 2 4"/></svg>`,
        tel: `<svg viewBox="0 0 24 24"><path d="M5 3h4l2 5-2.5 1.5a11 11 0 005 5L15 12l5 2v4a2 2 0 01-2 2A16 16 0 013 5a2 2 0 012-2z"/></svg>`,
        note: `<svg viewBox="0 0 24 24"><path d="M5 3h10l4 4v14H5z"/><path d="M15 3v4h4M8 12h8M8 16h6"/></svg>`,
        cash: `<svg viewBox="0 0 24 24"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.8"/><path d="M6 9.5v5M18 9.5v5"/></svg>`,
        star: `<svg viewBox="0 0 24 24"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>`,
        chk: `<svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M8 12.5l3 3 5.5-6"/></svg>`,
        ok: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M7.5 12.5l3 3 6-6.5"/></svg>`,
        bowl: `<svg viewBox="0 0 24 24"><path d="M3 12h18a9 9 0 01-18 0z"/><path d="M8 8c0-2 1.5-2 1.5-4M12 8c0-2 1.5-2 1.5-4M16 8c0-2 1.5-2 1.5-4"/></svg>`,
    };
    // Setangkai padi untuk hiasan
    const padi = (cls) => `<svg class="${cls}" viewBox="0 0 40 120"><path d="M20 118 C20 80 22 45 30 6"/>${[0, 1, 2, 3, 4, 5, 6].map(k => {
        const y = 22 + k * 12, x = 20 + (6 - k) * 1.3;
        return `<ellipse cx="${x - 6}" cy="${y}" rx="5.2" ry="2.3" transform="rotate(-38 ${x - 6} ${y})"/><ellipse cx="${x + 6}" cy="${y - 5}" rx="5.2" ry="2.3" transform="rotate(38 ${x + 6} ${y - 5})"/>`;
    }).join('')}</svg>`;
    const terraces = (cls) => `<svg class="${cls}" viewBox="0 0 400 60" preserveAspectRatio="none">${[0, 1, 2, 3, 4, 5].map(k => `<path d="M0 ${12 + k * 9} C80 ${4 + k * 9} 140 ${20 + k * 9} 220 ${12 + k * 9} S340 ${4 + k * 9} 400 ${12 + k * 9}" />`).join('')}</svg>`;

    // ---------- Angka ringkasan ----------
    const sudahDp = list.filter(r => parseFloat(r.dp) > 0).length;
    const rombongan = list.filter(r => pax(r) >= ROMBONGAN).length;
    const pctDp = list.length ? Math.round(sudahDp / list.length * 100) : 0;
    const denganCatatan = list.filter(r => String(r.tambahan || '').trim()).length;

    // ---------- Tanda catatan: ikon otomatis dari kata kunci di catatan ----------
    const TANDA = [
        { k: 'alergi', label: 'Alergi', re: /alergi|allerg|intoleran/i, svg: '<svg viewBox="0 0 24 24"><path d="M12 3l9.5 17h-19z"/><path d="M12 10v4.5M12 17.3v.2"/></svg>' },
        { k: 'diet', label: 'Diet / rasa', re: /vegetarian|vegan|(tidak|gak|nggak|ga|tanpa|jangan)\s+pedas|tanpa\s+(micin|msg|daging|bawang)|sambal\s+dipisah|halal|diet|matang|kurang\s+(manis|asin|gula)|tanpa\s+(gula|es)|less\s+sugar|(tidak|gak|nggak|ga)\s+(suka|makan)\s|pantang/i, svg: '<svg viewBox="0 0 24 24"><path d="M5 19C5 10 11 5 20 4c0 9-5 15-14 15"/><path d="M5 19l8-8"/></svg>' },
        { k: 'rayakan', label: 'Perayaan', re: /ulang\s*tahun|ultah|birthday|anniversary|wisuda|syukuran|lamaran|\bkue\b|kejutan|surprise/i, svg: '<svg viewBox="0 0 24 24"><path d="M4 21h16v-8H4z"/><path d="M4 16.5c2 1.4 4 1.4 6 0s4-1.4 6 0 3 1 4 0"/><path d="M12 13V9.5"/><path d="M12 7c-1.1-1-1.1-2.2 0-3.6 1.1 1.4 1.1 2.6 0 3.6z"/></svg>' },
        { k: 'kursi', label: 'Kursi khusus', re: /kursi\s+(bayi|anak|roda|bersandar)|baby\s*chair|high\s*chair|lansia|difabel|stroller|bayi/i, svg: '<svg viewBox="0 0 24 24"><path d="M7 3v18M7 12h10v9M7 8h8"/></svg>' },
        { k: 'vip', label: 'VIP', re: /\bvip\b|tamu\s+penting|pejabat|\bsambut(?!an)/i, svg: '<svg viewBox="0 0 24 24" class="fill"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>' },
        { k: 'waktu', label: 'Soal waktu', re: /telat|terlambat|meja\s+ditahan|tahan\s+meja|tepat\s+waktu|lebih\s+awal|datang\s+(jam|pukul)|sunset/i, svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/></svg>' },
        { k: 'alat', label: 'Perlengkapan', re: /colokan|stop\s*kontak|proyektor|sound|\bmic\b|mikrofon|banner|dekorasi|meja\s+panjang|musik|layar|\btv\b/i, svg: '<svg viewBox="0 0 24 24"><path d="M9 2v5M15 2v5M6 7h12v4a6 6 0 01-12 0z"/><path d="M12 17v5"/></svg>' },
        { k: 'bayar', label: 'Pembayaran', re: /bayar|tagihan|invoice|nota|kuitansi|lunas|split\s*bill/i, svg: '<svg viewBox="0 0 24 24"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.8"/></svg>' },
        { k: 'menyusul', label: 'Menu menyusul', re: /menu\s+menyusul|menyusul|belum\s+(pilih|tentu)\s+menu/i, svg: '<svg viewBox="0 0 24 24"><path d="M4 11h16v3a6 6 0 01-6 6h-4a6 6 0 01-6-6z"/><path d="M2 11h20"/><path d="M12 4v4"/></svg>' },
    ];
    const tandaDari = (t) => { t = String(t || ''); return t.trim() ? TANDA.filter(x => x.re.test(t)) : []; };
    const tandaHari = {}; list.forEach(r => tandaDari(r.tambahan).forEach(x => { tandaHari[x.k] = (tandaHari[x.k] || 0) + 1; }));
    const nAlergi = tandaHari.alergi || 0;
    const chip = (x) => `<span class="chip chip-${x.k}">${x.svg}${x.label}</span>`;
    const noteCell = (t) => {
        if (!String(t || '').trim()) return '<span class="muted">—</span>';
        const tg = tandaDari(t);
        let txt = esc(t);
        if (tg.some(x => x.k === 'alergi')) txt = txt.replace(/((?:alergi|allerg\w*|intoleran)[^.,;!\n]*)/gi, '<b class="hl">$1</b>');
        return (tg.length ? `<div class="chips">${tg.map(chip).join('')}</div>` : '') + `<div class="nt${tg.some(x => x.k === 'alergi') ? ' alert' : ''}">${txt}</div>`;
    };
    const legend = (o.showNote && Object.keys(tandaHari).length) ? `<div class="legend"><b>Tanda di kolom Catatan:</b>${TANDA.filter(x => tandaHari[x.k]).map(x => `<span>${x.svg}${x.label} <em>${tandaHari[x.k]}</em></span>`).join('')}</div>` : '';

    // ---------- Grafik kepadatan per jam (pax) ----------
    const hours = list.map(jamH).filter(h => h != null);
    let chartHtml = '', peakInfo = null;
    if (hours.length) {
        const h0 = Math.min(...hours), h1 = Math.max(...hours);
        const byH = {}; list.forEach(r => { const h = jamH(r); if (h != null) { byH[h] = byH[h] || { pax: 0, n: 0 }; byH[h].pax += pax(r); byH[h].n++; } });
        const maxP = Math.max(...Object.values(byH).map(x => x.pax), 1);
        const peak = Object.entries(byH).sort((a, b) => b[1].pax - a[1].pax)[0];
        peakInfo = { jam: String(peak[0]).padStart(2, '0') + '.00', pax: peak[1].pax, n: peak[1].n };
        let bars = '';
        for (let h = h0; h <= h1; h++) {
            const v = byH[h] || { pax: 0, n: 0 };
            bars += `<div class="bar${String(h) === peak[0] ? ' peak' : ''}"><i>${v.pax || ''}</i><b style="height:${Math.round(v.pax / maxP * 100)}%"></b><span>${String(h).padStart(2, '0')}</span></div>`;
        }
        chartHtml = `<div class="panel"><div class="ph"><span class="ic">${I.chart}</span><span>Kepadatan tamu per jam</span><em>puncak ${peakInfo.jam} · ${peakInfo.pax} pax</em></div><div class="bars">${bars}</div></div>`;
    }

    // ---------- Pemakaian tempat ----------
    const byT = {}; list.forEach(r => { const t = r.tempat || 'Belum diisi'; byT[t] = byT[t] || { pax: 0, n: 0 }; byT[t].pax += pax(r); byT[t].n++; });
    const tList = Object.entries(byT).sort((a, b) => b[1].pax - a[1].pax);
    const maxT = Math.max(...tList.map(x => x[1].pax), 1);
    const tempatHtml = `<div class="panel"><div class="ph"><span class="ic">${I.pin}</span><span>Tamu per tempat</span></div>${tList.map(([t, v]) =>
        `<div class="pl"><span class="pn">${esc(t)}</span><span class="pb"><b style="width:${Math.round(v.pax / maxT * 100)}%"></b></span><span class="pv"><b>${v.pax}</b> pax · ${v.n} res.</span></div>`).join('')}</div>`;

    // ---------- Rekap dapur: total porsi per menu ----------
    const byM = {};
    list.forEach(r => { if (Array.isArray(r.menus)) r.menus.forEach(m => { byM[m.name] = (byM[m.name] || 0) + (parseInt(m.quantity) || 0); }); });
    const mList = Object.entries(byM).sort((a, b) => b[1] - a[1]);
    const tanpaMenu = list.filter(r => !(Array.isArray(r.menus) && r.menus.length)).length;
    const dapurHtml = (o.showMenu && mList.length) ? `<section class="kitchen"><div class="kh"><span class="ic inv">${I.pot}</span><span>Rekap Dapur</span><em>total porsi seluruh reservasi hari ini${tanpaMenu ? ` · ${tanpaMenu} reservasi belum menentukan menu` : ''}</em></div>
        <div class="kgrid">${mList.map(([n, q]) => `<div class="ki">${I.bowl}<b>${q}</b><span>${esc(n)}</span></div>`).join('')}</div></section>` : '';

    // ---------- Kolom tabel (lebar dalam mm; total > 190 mm -> kertas mendatar) ----------
    const C = [
        { k: 'no', w: 7, th: `${I.hash}`, c: 'c' },
        { k: 'jam', w: 15, th: `${I.clk}Jam`, c: 'c' },
        { k: 'nama', w: 36, th: `${I.usr}Nama Tamu` },
        { k: 'pax', w: 14, th: `${I.ppl}Pax`, c: 'c' },
        { k: 'tempat', w: 22, th: `${I.pin}Tempat` },
        ...(o.showMenu ? [{ k: 'menu', w: 44, th: `${I.pot}Menu Pesanan` }] : []),
        ...(o.showHarga ? [{ k: 'tot', w: 21, th: `${I.cash}Total`, c: 'num' }] : []),
        ...(o.showDp ? [{ k: 'dp', w: 21, th: `${I.wal}DP`, c: 'num' }] : []),
        ...(o.showNote ? [{ k: 'note', w: 40, th: `${I.note}Catatan` }] : []),
        { k: 'cek', w: 14, th: `${I.chk}Hadir`, c: 'c' },
    ];
    const totW = C.reduce((s, c) => s + c.w, 0);
    const landscape = totW > 192;
    const colgroup = `<colgroup>${C.map(c => `<col style="width:${(c.w / totW * 100).toFixed(2)}%">`).join('')}</colgroup>`;

    const menuCell = (r) => {
        if (Array.isArray(r.menus) && r.menus.length > 0) {
            return '<ul class="menu">' + r.menus.map(m => {
                const qty = parseInt(m.quantity) || 0;
                const price = (typeof m.price === 'number') ? m.price : (menuPrices[m.name] || 0);
                const details = detailMenu[m.name] || [];
                return `<li><span class="q">${esc(m.quantity)}×</span><span class="n">${esc(m.name)}${o.showHarga ? ` <span class="pr">@${formatRupiah(price)}</span>` : ''}${details.length ? `<span class="det">${esc(details.join(', '))}</span>` : ''}</span></li>`;
            }).join('') + '</ul>';
        }
        return r.menu ? `<span class="plain">${esc(r.menu)}</span>` : '<span class="muted">Belum ada menu</span>';
    };

    let rowsHtml = '', lastH;
    list.forEach((r, i) => {
        const dp = parseFloat(r.dp) || 0;
        const h = o.sortBy === 'jam' ? jamH(r) : o.sortBy === 'tempat' ? String(r.tempat || '') : null;
        const jamBaru = h !== null && i > 0 && h !== lastH;
        lastH = h;
        const cell = {
            no: `<td class="c no">${i + 1}</td>`,
            jam: `<td class="c jam"><b>${esc(r.jam) || '—'}</b></td>`,
            nama: `<td class="nama"><span class="nm">${esc(r.nama) || '—'}</span>${o.showKontak && r.nomorHp ? `<small>${I.tel}${esc(r.nomorHp)}</small>` : ''}</td>`,
            pax: `<td class="c pax"><b>${pax(r) || '—'}</b>${pax(r) >= ROMBONGAN ? `<span class="tag">${I.star}Grup</span>` : ''}</td>`,
            tempat: `<td class="tempat">${esc(r.tempat) || '<span class="muted">—</span>'}</td>`,
            menu: `<td class="menucell">${menuCell(r)}</td>`,
            tot: `<td class="num tot">${rp(getReservationOrderTotal(r))}</td>`,
            dp: `<td class="num dp">${dp > 0 ? `<span class="ok">${I.ok}${formatRupiah(dp)}</span>${r.tipeDp ? `<small>${esc(r.tipeDp)}</small>` : ''}` : '<span class="belum">BELUM DP</span>'}</td>`,
            note: `<td class="note">${noteCell(r.tambahan)}</td>`,
            cek: `<td class="c cek"><span class="box"></span></td>`,
        };
        rowsHtml += `<tr class="row${i % 2 ? ' alt' : ''}${jamBaru ? ' jambaru' : ''}">${C.map(c => cell[c.k]).join('')}</tr>`;
    });

    const footCell = { no: '', jam: '', nama: `TOTAL · ${list.length} RESERVASI`, pax: String(o.totalPax), tempat: '', menu: '', tot: rp(o.totalOmset), dp: rp(o.totalDp), note: '', cek: '' };
    const foot = `<tr>${C.map(c => `<td class="${c.c || ''}">${footCell[c.k]}</td>`).join('')}</tr>`;

    const kpi = (icon, label, value, sub) => `<div class="kpi${String(value).startsWith('Rp') ? ' money' : ''}"><span class="ic big">${icon}</span><div><span class="kl">${label}</span><b>${value}</b>${sub ? `<em>${sub}</em>` : ''}</div></div>`;
    const kpis = [
        kpi(I.cal, 'Reservasi', list.length, `${tList.length} tempat terpakai`),
        kpi(I.ppl, 'Total tamu', o.totalPax + ' <small>pax</small>', list.length ? `rata-rata ${Math.round(o.totalPax / list.length)} pax / reservasi` : ''),
        ...(peakInfo ? [kpi(I.clk, 'Jam tersibuk', peakInfo.jam, `${peakInfo.pax} pax · ${peakInfo.n} reservasi`)] : []),
        ...(!(o.showDp && o.showHarga) ? [kpi(I.star, 'Rombongan', rombongan + ' <small>grup</small>', `${ROMBONGAN} pax ke atas`)] : []),
        ...(o.showNote && !(o.showDp && o.showHarga) ? [kpi(nAlergi ? TANDA[0].svg : I.note, nAlergi ? 'Ada alergi' : 'Ada catatan', nAlergi ? nAlergi + ' <small>res.</small>' : denganCatatan + ' <small>res.</small>', nAlergi ? `${denganCatatan} reservasi punya catatan` : 'baca kolom Catatan')] : []),
        ...(o.showDp ? [kpi(I.wal, 'DP terkumpul', rp(o.totalDp), `<span class="meter"><b style="width:${pctDp}%"></b></span>${sudahDp} dari ${list.length} sudah DP`)] : []),
        ...(o.showHarga ? [kpi(I.cash, 'Estimasi omset', rp(o.totalOmset), 'sebelum PPN')] : []),
    ].join('');

    const urut = { jam: 'waktu', nama: 'nama tamu', tempat: 'tempat' }[o.sortBy] || 'waktu';
    const [hari, sisa] = o.tanggalPanjang.split(', ');
    const [tgl, ...blnThn] = sisa.split(' ');

    return `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8">
<title>Daftar Reservasi – ${esc(o.tanggalPanjang)}</title>
<style>
  @page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 10mm 9mm 13mm;
    @bottom-left { content: "Dolan Sawah · Daftar Reservasi ${esc(o.tanggalPanjang)}"; font: 7.5pt "Segoe UI", Arial, sans-serif; color: #555; }
    @bottom-right { content: "Halaman " counter(page) " / " counter(pages); font: 7.5pt "Segoe UI", Arial, sans-serif; color: #555; } }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html { background: #e6e6e6; }
  body { margin: 0; color: #111; font: 8.6pt/1.35 "Segoe UI", Arial, Helvetica, sans-serif; font-variant-numeric: tabular-nums; }
  .page { background: #fff; max-width: ${landscape ? '297mm' : '210mm'}; margin: 16px auto; padding: 10mm 9mm; box-shadow: 0 2px 14px rgba(0,0,0,.18); }
  @media print { html { background: #fff; } .page { margin: 0; padding: 0; max-width: none; box-shadow: none; } }
  svg { width: 13px; height: 13px; fill: none; stroke: #000; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; flex: none; }
  .ic { display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 50%; background: #000; flex: none; }
  .ic svg { stroke: #fff; width: 12px; height: 12px; }
  .ic.big { width: 30px; height: 30px; } .ic.big svg { width: 17px; height: 17px; }
  .ic.inv { background: #fff; } .ic.inv svg { stroke: #000; }

  /* Kepala */
  .hero { position: relative; display: flex; align-items: center; gap: 14px; padding: 2px 4px 10px; overflow: hidden; }
  .hero .terr { position: absolute; right: 120px; top: 0; width: 42%; height: 100%; stroke: #cfcfcf; stroke-width: 1.1; }
  .hero .padi { position: absolute; top: -4px; height: 92px; width: 30px; stroke: #9a9a9a; stroke-width: 1.4; fill: #fff; }
  .hero .padi.a { right: 150px; transform: rotate(-8deg); } .hero .padi.b { right: 128px; height: 80px; top: 8px; transform: rotate(10deg); }
  .logo-img { position: relative; height: 76px; width: auto; display: block; }
  .ttl { position: relative; flex: 1; }
  h1 { margin: 0; font-size: 22pt; line-height: 1.05; font-weight: 800; letter-spacing: -.015em; }
  .sub { font-size: 8pt; color: #333; margin-top: 4px; display: flex; gap: 10px; align-items: center; }
  .sub span { display: inline-flex; align-items: center; gap: 3px; } .sub svg { width: 11px; height: 11px; }
  .datebox { position: relative; display: flex; align-items: stretch; border: 1.6pt solid #000; border-radius: 8px; overflow: hidden; background: #fff; }
  .datebox .dd { background: #000; color: #fff; font-size: 26pt; font-weight: 800; line-height: 1; padding: 6px 11px; display: flex; align-items: center; }
  .datebox .dm { padding: 5px 11px; display: flex; flex-direction: column; justify-content: center; }
  .datebox .dm b { font-size: 11pt; } .datebox .dm span { font-size: 8pt; }
  .orn { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; }
  .orn::before, .orn::after { content: ''; flex: 1; border-top: 2.4pt solid #000; border-bottom: .8pt solid #000; height: 3px; }
  .orn i { width: 7px; height: 7px; background: #000; transform: rotate(45deg); } .orn i.o { background: #fff; border: 1.2pt solid #000; }
  .meta { display: flex; justify-content: space-between; font-size: 7.3pt; color: #444; margin: -3px 0 8px; }

  /* Kartu ringkasan */
  .kpis { display: flex; gap: 6px; margin-bottom: 10px; }
  .kpi { flex: 1 1 0; min-width: 0; display: flex; gap: 7px; align-items: center; border: 1pt solid #000; border-radius: 8px; padding: 6px 8px; }
  .kpi.money { flex-grow: 1.35; }
  .kl { display: block; font-size: 6.5pt; letter-spacing: .12em; text-transform: uppercase; color: #333; }
  .kpi b { display: block; font-size: 13pt; font-weight: 800; line-height: 1.12; white-space: nowrap; }
  .kpi b small { font-size: 7.5pt; font-weight: 600; }
  .kpi em { display: block; font-style: normal; font-size: 6.5pt; color: #444; margin-top: 1px; }
  .meter { display: block; height: 4px; border: .6pt solid #000; border-radius: 3px; margin: 2px 0; overflow: hidden; }
  .meter b { display: block; height: 100%; background: #000; }

  /* Tabel utama */
  .tbl { border: 1.6pt solid #000; border-radius: 6px; overflow: hidden; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  thead { display: table-header-group; } tfoot { display: table-row-group; }
  th { background: #000; color: #fff; font-size: 7pt; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; text-align: left; padding: 6px 5px; border-right: .6pt solid #555; white-space: nowrap; }
  th svg { stroke: #fff; width: 11px; height: 11px; vertical-align: -2px; margin-right: 3px; }
  th:last-child, td:last-child { border-right: 0; }
  th.c, td.c { text-align: center; } th.num, td.num { text-align: right; }
  td { padding: 5px 5px; vertical-align: top; border-bottom: .6pt solid #9e9e9e; border-right: .6pt solid #c4c4c4; overflow-wrap: anywhere; }
  tr.row { break-inside: avoid; page-break-inside: avoid; }
  tr.alt td { background: #f1f1f1; }
  tr.jambaru td { box-shadow: inset 0 1.8pt 0 #000; padding-top: 7px; }
  td.no { color: #555; font-size: 7.5pt; }
  td.jam b { font-size: 10.5pt; font-weight: 800; }
  td.nama .nm { display: block; font-size: 11pt; font-weight: 800; line-height: 1.15; }
  td.nama small { display: flex; align-items: center; gap: 3px; font-size: 7.5pt; color: #222; margin-top: 2px; }
  td.nama small svg { width: 10px; height: 10px; }
  td.pax b { display: block; font-size: 12pt; font-weight: 800; line-height: 1.1; }
  .tag { white-space: nowrap; display: inline-flex; align-items: center; gap: 2px; margin-top: 2px; border: .8pt solid #000; border-radius: 8px; padding: 0 4px 0 3px; font-size: 6pt; font-weight: 800; text-transform: uppercase; letter-spacing: .04em; }
  .tag svg { width: 8px; height: 8px; fill: #000; stroke-width: 1; }
  td.tempat { font-weight: 700; }
  ul.menu { list-style: none; margin: 0; padding: 0; }
  ul.menu li { display: flex; gap: 4px; margin-bottom: 1px; }
  ul.menu .q { flex: none; min-width: 20px; font-weight: 800; }
  ul.menu .pr { color: #555; font-size: 7pt; white-space: nowrap; }
  ul.menu .det { display: block; color: #555; font-size: 7pt; line-height: 1.25; }
  .plain { } .muted { color: #888; font-style: italic; }
  td.note { font-size: 8.4pt; line-height: 1.3; }
  .chips { display: flex; flex-wrap: wrap; gap: 2px 3px; margin-bottom: 3px; }
  .chip { display: inline-flex; align-items: center; gap: 2px; border: .8pt solid #000; border-radius: 8px; padding: 0 5px 0 3px; font-size: 6pt; font-weight: 800; letter-spacing: .04em; text-transform: uppercase; white-space: nowrap; line-height: 1.5; }
  .chip svg, .legend svg { width: 9px; height: 9px; stroke-width: 2.2; }
  svg.fill { fill: #000; stroke-width: 1; }
  .chip-alergi { background: #000; color: #fff; } .chip-alergi svg { stroke: #fff; }
  .nt.alert { border: 1.6pt solid #000; border-radius: 3px; padding: 2px 4px; }
  .hl { font-weight: 800; text-decoration: underline; text-decoration-thickness: 1pt; }
  .legend { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 11px; font-size: 7pt; margin: -2px 0 8px; padding: 4px 8px; border: .8pt dashed #000; border-radius: 6px; }
  .legend span { display: inline-flex; align-items: center; gap: 3px; } .legend em { font-style: normal; font-weight: 800; }
  td.tot { font-weight: 700; white-space: nowrap; }
  td.dp { white-space: nowrap; } td.dp small { display: block; font-size: 6.8pt; color: #444; }
  .ok { display: inline-flex; align-items: center; gap: 3px; font-weight: 700; } .ok svg { width: 11px; height: 11px; }
  .belum { display: inline-block; border: 1.1pt dashed #000; padding: 0 4px; font-size: 6.6pt; font-weight: 800; letter-spacing: .05em; }
  .box { display: inline-block; width: 13px; height: 13px; border: 1.2pt solid #000; border-radius: 3px; margin-top: 1px; background: #fff; }
  tfoot td { background: #000 !important; color: #fff; font-weight: 800; padding: 6px 5px; border: 0; white-space: nowrap; font-size: 8.5pt; }
  body.lega td.nama .nm { font-size: 12pt; } body.lega td { padding: 6px 6px; } body.lega td.note, body.lega ul.menu { font-size: 9pt; }

  /* Ringkasan visual */
  .sec { display: flex; align-items: center; gap: 8px; margin: 14px 0 7px; font-size: 8pt; font-weight: 800; letter-spacing: .2em; text-transform: uppercase; break-after: avoid; }
  .sec::after { content: ''; flex: 1; border-top: 1pt solid #000; }
  .sec .padi { width: 12px; height: 30px; stroke: #000; stroke-width: 2; fill: #fff; }
  .visual { break-inside: avoid; }
  .insights { display: grid; grid-template-columns: 1.5fr 1fr; gap: 7px; margin-bottom: 8px; }
  .panel { border: 1pt solid #000; border-radius: 8px; padding: 7px 9px 6px; }
  .ph { display: flex; align-items: center; gap: 6px; font-size: 7pt; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; margin-bottom: 6px; }
  .ph em { margin-left: auto; font-style: normal; font-weight: 600; letter-spacing: 0; text-transform: none; color: #333; }
  .bars { display: flex; align-items: flex-end; gap: 3px; height: 70px; }
  .bar { flex: 1; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; }
  .bar b { width: 100%; background: repeating-linear-gradient(45deg, #000 0 1.3px, #fff 1.3px 3.2px); border: .8pt solid #000; border-bottom: 0; border-radius: 2px 2px 0 0; }
  .bar.peak b { background: #000; }
  .bar i { font-style: normal; font-size: 6.5pt; font-weight: 700; }
  .bar span { font-size: 6.3pt; color: #333; border-top: .8pt solid #000; width: 100%; text-align: center; padding-top: 1px; }
  .pl { display: grid; grid-template-columns: 1fr 1fr auto; align-items: center; gap: 6px; font-size: 7.6pt; margin: 3px 0; }
  .pn { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
  .pb { height: 8px; border: .7pt solid #000; border-radius: 4px; overflow: hidden; }
  .pb b { display: block; height: 100%; background: #000; }
  .pv { font-size: 7pt; color: #333; white-space: nowrap; }
  .kitchen { border: 1.4pt solid #000; border-radius: 8px; overflow: hidden; }
  .kh { display: flex; align-items: center; gap: 6px; background: #000; color: #fff; padding: 4px 9px; font-size: 7.5pt; font-weight: 800; letter-spacing: .12em; text-transform: uppercase; }
  .kh em { margin-left: auto; font-style: normal; font-weight: 400; letter-spacing: 0; text-transform: none; font-size: 7pt; }
  .kgrid { display: grid; grid-template-columns: repeat(${landscape ? 5 : 4}, 1fr); }
  .ki { display: flex; align-items: center; gap: 6px; padding: 5px 9px; border-right: .5pt dashed #888; border-top: .5pt dashed #888; margin-top: -.5pt; }
  .ki svg { width: 14px; height: 14px; } .ki b { font-size: 13pt; font-weight: 800; min-width: 20px; text-align: right; } .ki span { font-size: 8pt; }

  /* Kaki */
  .end { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 16px; break-inside: avoid; }
  .end .fine { font-size: 6.8pt; color: #444; max-width: 46%; }
  .sign { display: flex; gap: 22px; font-size: 7.5pt; }
  .sign > div { width: 120px; text-align: center; } .sign .line { border-top: .8pt solid #000; margin-top: 36px; padding-top: 3px; }
  .band { height: 22px; margin-top: 10px; break-inside: avoid; } .band svg { width: 100%; height: 100%; stroke: #c8c8c8; stroke-width: 1.1; }
</style></head><body class="${!o.showHarga && !o.showDp ? 'lega' : ''}"><div class="page">
  <div class="hero">${terraces('terr')}${padi('padi a')}${padi('padi b')}<img class="logo-img" src="${new URL('logo-dolan-sawah.png', location.href).href}" alt="Dolan Sawah">
    <div class="ttl"><h1>Daftar Reservasi</h1><div class="sub"><span>${I.cal}${list.length} reservasi</span><span>${I.ppl}${o.totalPax} tamu</span>${peakInfo ? `<span>${I.clk}tersibuk ${peakInfo.jam}</span>` : ''}</div></div>
    <div class="datebox"><div class="dd">${esc(tgl)}</div><div class="dm"><b>${esc(hari)}</b><span>${esc(blnThn.join(' '))}</span></div></div>
  </div>
  <div class="orn"><i class="o"></i><i></i><i class="o"></i></div>
  <div class="meta"><span>Diurutkan menurut ${urut}${o.sortBy === 'jam' ? ' · garis tebal = jam berganti' : o.sortBy === 'tempat' ? ' · garis tebal = tempat berganti' : ''}</span><span>Dicetak ${dicetak}</span></div>
  ${legend}
  <div class="kpis">${kpis}</div>
  <div class="tbl"><table>${colgroup}
    <thead><tr>${C.map(c => `<th class="${c.c || ''}">${c.th}</th>`).join('')}</tr></thead>
    <tbody>${rowsHtml}</tbody>
    <tfoot>${foot}</tfoot>
  </table></div>
  <div class="visual">
    <div class="sec">${padi('padi')}Ringkasan hari ini</div>
    <div class="insights">${chartHtml}${tempatHtml}</div>
    ${dapurHtml}
  </div>
  <div class="end"><div class="fine">${o.showHarga ? 'Total = estimasi pesanan sebelum PPN. ' : ''}Reservasi yang dibatalkan tidak dicantumkan. Batang hitam penuh pada grafik = jam tersibuk.</div>
  <div class="sign"><div><div class="line">Disiapkan oleh</div></div><div><div class="line">Diperiksa oleh</div></div></div></div>
  <div class="band">${terraces('')}</div>
</div></body></html>`;
}


/**
 * 20. BUSINESS INTELLIGENCE (ANALISIS) - FULL VERSION
 */
let chartInstance = null, chartHours = null, chartMenu = null;

function initAnalysisFilters() {
    const yearSel = document.getElementById('anl-year-ui');
    const monthSel = document.getElementById('anl-month-ui');
    if (yearSel && yearSel.options.length === 0) {
        const currentY = new Date().getFullYear();
        yearSel.innerHTML = '';
        for (let y = currentY; y >= 2024; y--) yearSel.innerHTML += `<option value="${y}">${y}</option>`;
        monthSel.innerHTML = '<option value="all">Semua Bulan</option>';
        monthNames.forEach((m, idx) => monthSel.innerHTML += `<option value="${idx}">${m}</option>`);
    }
}

async function runUIAnalysis(force) {
    const chartCanvas = document.getElementById('mainChart');
    if (!chartCanvas) return;

    if (!allReservationsCache || force || Date.now() - allReservationsCacheAt > 300000) {
        showLoader();
        try { 
            const snap = await db.collection('reservations').get(); 
            allReservationsCache = snap.docs.map(d => d.data()); allReservationsCacheAt = Date.now();
        } catch (e) { 
            hideLoader(); return; 
        }
        hideLoader();
    }
    
    const yearSel = document.getElementById('anl-year-ui');
    const monthSel = document.getElementById('anl-month-ui');
    const selectedYear = parseInt(yearSel.value);
    const selectedMonth = monthSel.value === 'all' ? 'all' : parseInt(monthSel.value);

    const periodData = allReservationsCache.filter(r => {
        if (!r.date) return false;
        const y = parseInt(r.date.slice(0, 4), 10), m = parseInt(r.date.slice(5, 7), 10) - 1;
        const matchYear = y === selectedYear;
        const matchMonth = selectedMonth === 'all' ? true : m === selectedMonth;
        return matchYear && matchMonth;
    });
    const filteredData = periodData.filter(isActive);
    const cancelledCount = periodData.length - filteredData.length;

    // KPI
    const totalRevenue = filteredData.reduce((acc, curr) => acc + getReservationOrderTotal(curr), 0); // nilai pesanan (sebelum PPN)
    const totalDp = periodData.reduce((acc, curr) => acc + (parseInt(curr.dp)||0), 0);
    const totalPax = filteredData.reduce((acc, curr) => acc + (parseInt(curr.jumlah)||0), 0);
    const totalTrans = filteredData.length;
    const aov = totalTrans > 0 ? Math.round(totalRevenue / totalTrans) : 0;
    
    document.getElementById('stat-kpi-revenue').textContent = `Rp ${formatRupiah(totalRevenue)}`;
    document.getElementById('stat-kpi-pax').textContent = totalPax;
    document.getElementById('stat-kpi-aov').textContent = `Rp ${formatRupiah(aov)}`;
    document.getElementById('stat-kpi-dp').textContent = `Rp ${formatRupiah(totalDp)}`;
    const cancelEl = document.getElementById('stat-kpi-cancel');
    if (cancelEl) cancelEl.textContent = periodData.length ? `${(cancelledCount / periodData.length * 100).toFixed(1)}% (${cancelledCount})` : '0%';

    // Charts Data
    let labels = [], dataPoints = [];
    if (selectedMonth === 'all') {
        labels = monthNames.map(m => m.substr(0,3));
        dataPoints = Array(12).fill(0);
        filteredData.forEach(r => { dataPoints[parseInt(r.date.slice(5, 7), 10) - 1]++; });
    } else {
        const days = new Date(selectedYear, selectedMonth + 1, 0).getDate();
        labels = Array.from({length: days}, (_, i) => (i+1).toString());
        dataPoints = Array(days).fill(0);
        filteredData.forEach(r => { dataPoints[parseInt(r.date.slice(8, 10), 10) - 1]++; });
    }

    const hoursCounts = {}, menuCounts = {}, customerStats = {};
    filteredData.forEach(r => {
        if (r.jam) { const h = r.jam.split(':')[0]; hoursCounts[h] = (hoursCounts[h] || 0) + 1; }
        if (r.menus && Array.isArray(r.menus)) {
            r.menus.forEach(m => { menuCounts[m.name] = (menuCounts[m.name] || 0) + (parseInt(m.quantity) || 0); });
        } else if (r.menu) {
            menuCounts[r.menu] = (menuCounts[r.menu] || 0) + 1;
        }
        const name = r.nama ? r.nama.trim() : 'Tanpa Nama';
        const key = cleanPhoneNumber(r.nomorHp) || name.toLowerCase();
        const cs = customerStats[key] || (customerStats[key] = { name, n: 0 });
        cs.n++;
    });

    const sortedHours = Object.keys(hoursCounts).sort();
    const hoursData = sortedHours.map(h => hoursCounts[h]);
    const topMenus = Object.entries(menuCounts).sort((a,b) => b[1] - a[1]).slice(0, 5);
    const topCustomers = Object.values(customerStats).sort((a,b) => b.n - a.n).slice(0, 10);

    // Render Charts
    const ctx = chartCanvas.getContext('2d');
    if (chartInstance) chartInstance.destroy();
    chartInstance = new Chart(ctx, {
        type: 'line', 
        data: { labels: labels, datasets: [{ label: 'Reservasi', data: dataPoints, borderColor: '#10b981', backgroundColor: 'rgba(16, 185, 129, 0.1)', fill: true, tension: 0.3 }] },
        options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } }
    });

    const ctxHoursEl = document.getElementById('hoursChart');
    if (ctxHoursEl) {
        const ctxH = ctxHoursEl.getContext('2d');
        if (chartHours) chartHours.destroy();
        chartHours = new Chart(ctxH, {
            type: 'bar',
            data: { labels: sortedHours.map(h => `${h}:00`), datasets: [{ label: 'Transaksi', data: hoursData, backgroundColor: '#3b82f6', borderRadius: 4 }] },
            options: { responsive: true, maintainAspectRatio: false }
        });
    }

    const ctxMenuEl = document.getElementById('menuChart');
    if (ctxMenuEl) {
        const ctxM = ctxMenuEl.getContext('2d');
        if (chartMenu) chartMenu.destroy();
        chartMenu = new Chart(ctxM, {
            type: 'doughnut',
            data: { labels: topMenus.map(i => i[0]), datasets: [{ data: topMenus.map(i => i[1]), backgroundColor: ['#f59e0b', '#ef4444', '#10b981', '#3b82f6', '#8b5cf6'] }] },
            options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { boxWidth: 10 } } } }
        });
    }

    // Top Customer Table
    const tableBody = document.getElementById('top-customer-table');
    if (tableBody) {
        tableBody.innerHTML = topCustomers.map((c,i) => `
            <tr style="border-bottom:1px solid #eee;">
                <td style="padding:10px; font-weight:600;">${i+1}. ${escapeHtml(c.name)}</td>
                <td style="padding:10px; text-align:center;"><span class="pill" style="background:#f3f4f6;">${c.n}x</span></td>
            </tr>
        `).join('');
    }
    
    showToast("Data Analisis Diperbarui");
}


/**
 * 21. SETTINGS & HELPERS
 */
document.addEventListener('DOMContentLoaded', () => applySavedBackground());

// Hanya https, tanpa kutip/kurung/spasi agar tidak bisa keluar dari url('...')
function safeBgUrl(u) {
    try { const x = new URL(u); return (x.protocol === 'https:' && !/['"()\\\s]/.test(u)) ? x.href : ''; } catch (e) { return ''; }
}
function saveCustomBackground() {
    const url = document.getElementById('bgUrlInput').value.trim();
    if (!url) return showToast("URL kosong", "error");
    const safe = safeBgUrl(url);
    if (!safe) return showToast("URL harus https dan tanpa tanda kutip/kurung.", "error");
    localStorage.setItem(BG_STORAGE_KEY, safe); applySavedBackground(); showToast("Background diganti", "success");
}
function resetBackground() { localStorage.removeItem(BG_STORAGE_KEY); applySavedBackground(); showToast("Reset default"); }
function setBgFromPreset(el) {
    let style = el.style.backgroundImage;
    let url = style.slice(4, -1).replace(/"/g, "");
    localStorage.setItem(BG_STORAGE_KEY, url); applySavedBackground(); showToast("Tema diterapkan");
}
function applySavedBackground() {
    const saved = localStorage.getItem(BG_STORAGE_KEY);
    const root = document.documentElement;
    if (safeBgUrl(saved || '')) root.style.setProperty('--bg-image', `url('${safeBgUrl(saved)}')`);
    else root.style.setProperty('--bg-image', "url('https://images.unsplash.com/photo-1500382017468-9049fed747ef?q=80&w=2232&auto=format&fit=crop')");
}

function sendThankYouMessage(id) {
    const r = findReservationById(id);
    if (!r) return showToast("Data tidak ditemukan", "error");
    if (!r.nomorHp) return showToast("Nomor HP tidak tersedia", "error");
    const nm = r.nama, hp = r.nomorHp;
    const msg = `Halo Kak *${nm}* 👋,\n\nTerima kasih banyak sudah berkunjung ke *Dolan Sawah* hari ini. 🙏\n\nDitunggu kedatangannya kembali! ✨`;
    window.open(`https://wa.me/${cleanPhoneNumber(hp)}?text=${encodeURIComponent(msg)}`, '_blank');
    db.collection('reservations').doc(id).update({ thankYouSent: true });
    const btn = document.getElementById(`thank-btn-${id}`);
    if (btn) { btn.disabled = true; btn.style.opacity = 0.5; }
}

function contactPersonal(id) {
    let r = null;
    for (const k in dataReservasi) {
        const found = dataReservasi[k].find(x => x.id === id);
        if (found) { r = found; break; }
    }
    if (!r) return showToast("Data tidak ditemukan", "error");
    const msg = `Halo Kak *${r.nama}* 👋,\n\nKami dari *Dolan Sawah* ingin konfirmasi reservasi tgl ${r.date} jam ${r.jam}.\n\nApakah ada perubahan? Terima kasih.`;
    window.open(`https://wa.me/${cleanPhoneNumber(r.nomorHp)}?text=${encodeURIComponent(msg)}`, '_blank');
}

function shareViaWhatsApp(type) {
    if (type === 'day') {
        if (!tanggalDipilih) return showToast("Pilih tanggal dulu!", "error");
        const list = (dataReservasi[tanggalDipilih] || []).filter(isActive);
        let msg = `*LAPORAN ${tanggalDipilih}*\nTotal: ${list.length} Reservasi\n\n`;
        list.forEach((r,i) => msg += `${i+1}. ${r.nama} (${r.jam}) - ${r.jumlah} pax\n`);
        window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
    }
}


/**
 * STATUS RESERVASI & PENCARIAN GLOBAL
 * status: 'konfirmasi' (bawaan/kosong) | 'hadir' | 'batal'. Yang batal tidak dihitung ke tamu,
 * kapasitas, laporan cetak, dan analisis (tetap tersimpan, tidak dihapus permanen).
 */
const isActive = r => !r || r.status !== 'batal';
let pendingPickDay = 0;
let globalSearchCache = null, globalSearchCacheAt = 0;

async function setReservationStatus(id, status) {
    if (!['konfirmasi', 'hadir', 'batal'].includes(status)) return;
    try {
        await db.collection('reservations').doc(id).update({ status });
        showToast(status === 'batal' ? 'Reservasi dibatalkan (tidak dihitung ke kapasitas).' : 'Status diperbarui.', 'success');
        globalSearchCache = null; allReservationsCache = null;
    } catch (e) { console.error(e); showToast('Gagal mengubah status.', 'error'); }
}

function showGlobalSearch() {
    const popup = document.getElementById('globalSearchPopup');
    popup.innerHTML = `
      <div class="popup-header" style="padding: 20px; background: var(--primary); color: white; display: flex; justify-content: space-between;">
          <h3 style="margin:0;"><i class="fas fa-search"></i> Cari Semua Reservasi</h3>
          <button class="close-popup-btn" onclick="closePopup('globalSearchPopup')" style="background:none; border:none; color:white; font-size:1.5rem; cursor:pointer;">&times;</button>
      </div>
      <div class="popup-content" style="padding:20px;">
          <input type="search" id="globalSearchInput" class="glass-input" placeholder="Nama, nomor HP, tempat, atau menu..." oninput="runGlobalSearch(this.value)" style="margin-bottom:12px;" autocomplete="off">
          <div id="globalSearchResults" style="max-height:55vh; overflow-y:auto; border:1px solid rgba(0,0,0,0.05); border-radius:12px; background:white;">
              <p style="padding:20px; text-align:center; color:#888;">Ketik minimal 2 huruf.</p>
          </div>
      </div>`;
    popup.style.display = 'block'; overlay.style.display = 'block';
    setTimeout(() => { const i = document.getElementById('globalSearchInput'); if (i) i.focus(); }, 50);
}

let _gsTimer = null;
function runGlobalSearch(q) {
    clearTimeout(_gsTimer);
    _gsTimer = setTimeout(() => doGlobalSearch(q), 250);
}

async function doGlobalSearch(q) {
    const box = document.getElementById('globalSearchResults');
    if (!box) return;
    q = (q || '').trim().toLowerCase();
    if (q.length < 2) { box.innerHTML = '<p style="padding:20px; text-align:center; color:#888;">Ketik minimal 2 huruf.</p>'; return; }
    if (!globalSearchCache || Date.now() - globalSearchCacheAt > 300000) {
        box.innerHTML = '<p style="padding:20px; text-align:center; color:#888;">Memuat data...</p>';
        try {
            const snap = await db.collection('reservations').get();
            globalSearchCache = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            globalSearchCacheAt = Date.now();
        } catch (e) { box.innerHTML = '<p style="padding:20px; text-align:center; color:#b91c1c;">Gagal memuat data.</p>'; return; }
    }
    const digits = q.replace(/[^0-9]/g, '');
    const hits = globalSearchCache.filter(r =>
        (r.nama && r.nama.toLowerCase().includes(q)) ||
        (r.tempat && r.tempat.toLowerCase().includes(q)) ||
        (digits.length >= 3 && r.nomorHp && cleanPhoneNumber(r.nomorHp).includes(digits.startsWith('0') ? '62' + digits.slice(1) : digits)) ||
        (Array.isArray(r.menus) && r.menus.some(m => m.name && m.name.toLowerCase().includes(q))) ||
        (r.menu && r.menu.toLowerCase().includes(q))
    ).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 50);
    if (!hits.length) { box.innerHTML = '<p style="padding:20px; text-align:center; color:#888;">Tidak ditemukan.</p>'; return; }
    box.innerHTML = hits.map(r => {
        const ok = /^\d{4}-\d{2}-\d{2}$/.test(r.date || '');
        const badge = r.status === 'batal' ? ' <span class="pill" style="background:#fee2e2;color:#991b1b;">Batal</span>'
                    : r.status === 'hadir' ? ' <span class="pill" style="background:#dbeafe;color:#1e40af;">Hadir</span>' : '';
        return `<div class="menu-item" ${ok ? `role="button" tabindex="0" onclick="gotoReservationDate('${escapeForJsAttr(r.date)}')"` : ''} style="padding:12px 15px; border-bottom:1px solid #f1f5f9; cursor:${ok ? 'pointer' : 'default'};">
            <div style="font-weight:600;">${escapeHtml(r.nama)}${badge}</div>
            <div style="font-size:0.8rem; color:#666;">${escapeHtml(r.date)} &bull; ${escapeHtml(r.jam)} &bull; ${escapeHtml(r.tempat)} &bull; ${escapeHtml(r.jumlah)} org</div>
        </div>`;
    }).join('');
}

// Lompat ke tanggal sebuah reservasi di kalender.
function gotoReservationDate(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
    closePopup('globalSearchPopup');
    switchTab('calendar');
    const y = parseInt(dateStr.slice(0, 4), 10), m = parseInt(dateStr.slice(5, 7), 10) - 1, d = parseInt(dateStr.slice(8, 10), 10);
    if (y === currentYear && m === currentMonth) { pilihTanggal(d); return; }
    currentYear = y; currentMonth = m;
    kembaliKeKalender();
    pendingPickDay = d;
    loadReservationsForCurrentMonth();
}

/**
 * 22. UTILITY HELPER FUNCTIONS (GLOBAL)
 */
// Tanggal lokal YYYY-MM-DD (toISOString memakai UTC dan salah hari antara 00:00-07:00 WIB)
function localDateStr(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function formatRupiah(amount) {
    if (amount === null || amount === undefined || isNaN(amount)) return '0';
    return Number(amount).toLocaleString('id-ID');
}
// Sama persis dengan getReservationOrderTotal di upgradeV2.html: harga custom
// yang menempel langsung di item (item.price) didahulukan di atas harga
// master menu -- kalau tidak, menu "Custom"/admin-added akan salah dihitung
// Rp0 (lihat perbaikan ds-information-board.html untuk bug yang sama).
function getReservationOrderTotal(r) {
    if (typeof r.orderTotal === 'number') return r.orderTotal;
    if (Array.isArray(r.menus) && r.menus.length > 0) {
        return r.menus.reduce((sum, item) => {
            const price = (typeof item.price === 'number') ? item.price : (menuPrices[item.name] || 0);
            return sum + price * (parseInt(item.quantity) || 0);
        }, 0);
    }
    if (r.menu) { return menuPrices[r.menu] || 0; }
    return 0;
}
// Cari reservasi (bulan yang sedang dimuat) lewat id.
function findReservationById(id) {
    for (const k in dataReservasi) {
        const found = dataReservasi[k].find(x => x.id === id);
        if (found) return found;
    }
    return null;
}
// Hanya field yang memang dikirim form publik yang boleh masuk ke 'reservations',
// dengan bentuk & batas yang dicek. Field sembarang dari publik dibuang.
function pickRequestFields(req) {
    const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
    const date = str(req.date, 10), jam = str(req.jam, 5);
    const jumlah = parseInt(req.jumlah, 10);
    const nama = str(req.nama, 100), tempat = str(req.tempat, 100);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(jam) || !nama || !tempat
        || !Number.isInteger(jumlah) || jumlah < 1 || jumlah > 5000) {
        throw new Error('INVALID_REQUEST');
    }
    const menus = (Array.isArray(req.menus) ? req.menus : []).map(m => ({
        name: str(m && m.name, 100), quantity: parseInt(m && m.quantity, 10)
    })).filter(m => m.name && Number.isInteger(m.quantity) && m.quantity > 0 && m.quantity <= 100000);
    return { date, jam, jumlah, nama, tempat, menus,
             nomorHp: cleanPhoneNumber(str(req.nomorHp, 20)), tambahan: str(req.tambahan, 1000) };
}
// ---- Pengaturan tagihan -----------------------------------------------------
function sanitizeBusinessConfig(d) {
    const def = DEFAULT_BUSINESS_CONFIG;
    const pct = (v, fb) => { const n = Number(v); return (isFinite(n) && n >= 0 && n <= 100) ? n : fb; };
    const banks = Array.isArray(d && d.banks)
        ? d.banks.map(b => ({ name: String((b && b.name) || '').trim().slice(0, 30), number: String((b && b.number) || '').trim().slice(0, 40) }))
                 .filter(b => b.name && /^[0-9 .-]{4,40}$/.test(b.number))
        : [];
    return {
        ppnPercent: pct(d && d.ppnPercent, def.ppnPercent),
        dpPercent: pct(d && d.dpPercent, def.dpPercent),
        accountName: String((d && d.accountName) || def.accountName).trim().slice(0, 80) || def.accountName,
        banks: banks.length ? banks : def.banks
    };
}

async function loadBusinessConfig() {
    try {
        const snap = await db.collection('settings').doc('business').get();
        if (snap.exists) businessConfig = sanitizeBusinessConfig(snap.data());
    } catch (e) { console.warn("Pengaturan tagihan: pakai bawaan.", e); }
    renderBusinessSettings();
}

function renderBusinessSettings() {
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    set('cfgPpn', businessConfig.ppnPercent);
    set('cfgDp', businessConfig.dpPercent);
    set('cfgAccountName', businessConfig.accountName);
    set('cfgBanks', businessConfig.banks.map(b => b.name + ': ' + b.number).join('\n'));
}

async function saveBusinessSettings() {
    const lines = document.getElementById('cfgBanks').value.split('\n').map(s => s.trim()).filter(Boolean);
    const banks = lines.map(l => { const i = l.indexOf(':'); return { name: l.slice(0, i).trim(), number: l.slice(i + 1).trim() }; });
    const cfg = {
        ppnPercent: Number(document.getElementById('cfgPpn').value),
        dpPercent: Number(document.getElementById('cfgDp').value),
        accountName: document.getElementById('cfgAccountName').value,
        banks
    };
    const bankOk = banks.length > 0 && banks.every(b => b.name && /^[0-9 .-]{4,40}$/.test(b.number));
    if (!bankOk) return showToast("Format rekening: 'Nama Bank: nomor' per baris.", "error");
    if (!(cfg.ppnPercent >= 0 && cfg.ppnPercent <= 100 && cfg.dpPercent >= 0 && cfg.dpPercent <= 100)) return showToast("PPN dan DP harus 0-100.", "error");
    if (!cfg.accountName.trim()) return showToast("Nama pemilik rekening wajib diisi.", "error");
    showLoader();
    try {
        const clean = sanitizeBusinessConfig(cfg);
        await db.collection('settings').doc('business').set(clean);
        businessConfig = clean;
        showToast("Pengaturan tagihan disimpan.", "success");
    } catch (e) { console.error(e); showToast("Gagal menyimpan (cek aturan Firestore untuk koleksi settings).", "error"); }
    finally { hideLoader(); }
}

function bankInfoText() {
    return businessConfig.banks.map(b => `✅ *${b.name}: ${b.number}*\n`).join('') + `A/n ${businessConfig.accountName}\n\n`;
}

// ---- Kapasitas --------------------------------------------------------------
// Jumlah tamu yang sudah ada pada tanggal+tempat yang sama dijumlahkan (sama seperti form publik);
// bila melebihi kapasitas, admin ditanya dulu. Gagal baca = jangan menghalangi.
async function confirmCapacity(date, tempat, jumlah, excludeId) {
    try {
        const loc = Object.values(locationsData).find(l => l.name === tempat);
        if (!loc || !loc.capacity || !date) return true;
        const snap = await db.collection('reservations').where('date', '==', date).get();
        let used = 0;
        snap.forEach(d => { const x = d.data(); if (d.id !== excludeId && x.tempat === tempat && isActive(x)) used += parseInt(x.jumlah) || 0; });
        if (used + jumlah <= loc.capacity) return true;
        const res = await Swal.fire({
            icon: 'warning', title: 'Kapasitas terlampaui',
            text: `${tempat} pada ${date}: sudah ${used} + ${jumlah} baru = ${used + jumlah} dari kapasitas ${loc.capacity}. Tetap lanjutkan?`,
            showCancelButton: true, confirmButtonText: 'Tetap lanjutkan', cancelButtonText: 'Batal', confirmButtonColor: '#d97706'
        });
        return res.isConfirmed;
    } catch (e) { console.warn("Cek kapasitas dilewati:", e); return true; }
}

// Nomor HP -> format internasional tanpa '+': 0812.. / 812.. / +62812.. -> 62812..
function cleanPhoneNumber(phone) {
    if (!phone) return '';
    let d = phone.toString().replace(/[^0-9]/g, '');
    if (d.startsWith('0')) d = '62' + d.slice(1);
    else if (d.startsWith('8')) d = '62' + d;
    return d;
}
function isValidPhone(phone) { 
    const cleaned = cleanPhoneNumber(phone);
    return /^[0-9]{10,14}$/.test(cleaned); 
}
function escapeHtml(text) {
  if (text === null || text === undefined) return '';
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}
// Untuk data yang disisipkan ke dalam onclick="fn('...')" -- escapeHtml saja
// TIDAK cukup di sini: ia meng-escape ke entity HTML, bukan ke string JS, jadi
// nama menu yang mengandung tanda kutip (mis. "Chef's Special") tetap merusak
// atribut onclick. Sama persis dengan escapeForJsAttr di upgradeV2.html.
function escapeForJsAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, ' ')
    .replace(/\r/g, '');
}
function showToast(message, type = 'success') {
    let icon = type === 'error' ? '<i class="fas fa-exclamation-circle"></i>' : '<i class="fas fa-check-circle"></i>';
    if(type === 'info') icon = '<i class="fas fa-info-circle"></i>';
    toast.innerHTML = `${icon} &nbsp; `;
    toast.appendChild(document.createTextNode(String(message)));
    toast.className = `toast ${type}`;
    toast.style.display = 'block';
    setTimeout(() => { toast.style.opacity = 1; }, 10);
    setTimeout(() => { 
        toast.style.opacity = 0;
        setTimeout(() => { toast.style.display = 'none'; }, 300);
    }, 3500);
}
async function confirmDialog(title, text, okLabel) {
    const r = await Swal.fire({ title, text, icon: 'warning', showCancelButton: true, confirmButtonText: okLabel || 'Ya', cancelButtonText: 'Batal', confirmButtonColor: '#ef4444', cancelButtonColor: '#94a3b8' });
    return r.isConfirmed;
}
function showLoader() { if (loadingOverlay) loadingOverlay.style.display = 'flex'; }
function hideLoader() { if (loadingOverlay) loadingOverlay.style.display = 'none'; }
function closePopup(popupId) {
    const popup = document.getElementById(popupId);
    if(popup) popup.style.display = 'none';
    if(overlay) overlay.style.display = 'none';
}
function forceSync() { 
    showLoader(); 
    setTimeout(() => location.reload(), 800); 
}
function toggleNotificationDropdown(e) { 
    e.stopPropagation(); 
    const d = document.getElementById('notification-dropdown'); 
    // Dropdown ada di header desktop yang disembunyikan di HP: di HP pindahkan ke <body> agar lonceng di header HP bisa membukanya.
    if (!d._home) d._home = d.parentNode;
    const host = window.innerWidth <= 768 ? document.body : d._home;
    if (d.parentNode !== host) host.appendChild(d);
    d.classList.toggle('dd-mobile', host === document.body);
    d.style.display = d.style.display === 'block' ? 'none' : 'block'; 
}
window.addEventListener('click', () => { 
    const d = document.getElementById('notification-dropdown'); 
    if(d) d.style.display = 'none'; 
});

/**
 * 23. AKSESIBILITAS & INTERAKSI DASAR
 * - tombol ikon mendapat aria-label dari title
 * - elemen div yang bisa diklik bisa dijangkau keyboard (Tab, Enter, Spasi)
 * - Enter pada form login = Masuk
 */
(function initA11y() {
    const CLICKABLE = '.nav-item, .notif-icon, #notification-bell-container, .stat-card.clickable, .notification-item, .theme-option';
    const fixLabels = root => {
        if (!root.querySelectorAll) return;
        const all = [root, ...root.querySelectorAll('button, ' + CLICKABLE)];
        all.forEach(el => {
            if (!el.matches) return;
            if (el.matches('button') && !el.hasAttribute('aria-label')) {
                const label = el.getAttribute('title') || (el.textContent.trim() === '\u00d7' ? 'Tutup' : '');
                if (label) el.setAttribute('aria-label', label);
            }
            if (el.matches(CLICKABLE) && !el.hasAttribute('tabindex')) { el.setAttribute('tabindex', '0'); el.setAttribute('role', 'button'); }
        });
    };
    fixLabels(document);
    new MutationObserver(muts => muts.forEach(m => m.addedNodes.forEach(n => { if (n.nodeType === 1) fixLabels(n); })))
        .observe(document.body, { childList: true, subtree: true });

    document.addEventListener('keydown', e => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[role="button"][onclick]') && e.target.tagName !== 'BUTTON') {
            e.preventDefault();
            e.target.click();
        }
    });
    ['loginEmail', 'loginPassword'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('keydown', e => { if (e.key === 'Enter') handleLogin(); });
    });
})();

console.log("Dolan Sawah App Loaded: Ultimate Edition (Modular Uncompressed).");


// ============================================================================
// MODUL TERINTEGRASI: Dasbor Admin (dolansawahhomepage/5672231.html) & Reservasi V6 (reservasids/upgradeV2.html)
// Dimuat di dalam aplikasi ini lewat iframe se-origin: login Firebase yang sama berlaku otomatis, tidak perlu pindah aplikasi.
// ============================================================================

/** Muat modul saat pertama dibuka (atau muat ulang dengan parameter bila diminta), lalu sesuaikan tingginya ke layar. */
function openModule(tabId, query) {
    const fr = document.getElementById('frame-' + tabId);
    if (!fr) return;
    const base = fr.dataset.src;
    if (query !== undefined) fr.src = base + (query ? '?' + query : '');
    else if (!fr.getAttribute('src')) fr.src = base;
    sizeModuleFrames();
}

function sizeModuleFrames() {
    document.querySelectorAll('.mod-frame').forEach(fr => {
        const sec = fr.closest('.content-section');
        if (!sec || sec.style.display === 'none') return;
        const top = fr.getBoundingClientRect().top;
        fr.style.height = Math.max(420, window.innerHeight - Math.max(0, top) - 12) + 'px';
    });
}
window.addEventListener('resize', sizeModuleFrames);

/** Pesan dari modul (hanya dari origin yang sama): mis. "Setujui" di Dasbor Admin membuka Reservasi V6 tepat di reservasi barunya. */
window.addEventListener('message', (e) => {
    if (e.origin !== window.location.origin || !e.data || e.data.ds !== 'open') return;
    if (e.data.modul === 'reservasi') { switchTab('modResv'); openModule('modResv', String(e.data.q || '')); }
    else if (e.data.modul === 'dashboard') { switchTab('modDash'); openModule('modDash', String(e.data.q || '')); }
});
