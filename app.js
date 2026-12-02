/* ═══════════════════════════════════════════════════════════════════════════
   ReSell — Application Logic & Client-Side Database Engine
   ───────────────────────────────────────────────────────────────────────────
   Loaded as a CLASSIC script from the end of <body> in index.html:
       <script src="app.js"></script>

   Classic (not type="module") is deliberate: every top-level `function` here
   becomes a global, which is what the inline onclick="..." handlers all over
   index.html need. Do NOT add `type="module"` to the tag — doing so scopes
   these declarations to the module and every inline handler breaks with
   "X is not defined". The Firebase SDK (which is ESM-only) is pulled in with
   a dynamic import() at the bottom of this file instead.

   Layout of this file:
     1. Storage layer .............. window.DB (localStorage wrapper)
     2. Clean default state ........ first-run / signed-out seed data
     3. Catalog constants .......... BRANDS, BOM_BASE, COND_MULT, STORE_ITEMS
     4. Navigation & chrome ........ nav / modals / toast
     5. Profile & database UI ...... renderDatabaseUI + record removal
     6. Sell flow .................. valuation, disassembly, trend chart
     7. Vision scan ................ mock computer-vision estimator
     8. Storefront ................. filters, PDP, cart, checkout
     9. AI advisor ................. chat log + response generator
    10. Pickup / location / avatar
    11. Motion & scroll effects .... counters, confetti, reveal, dot rail
    12. Firebase auth bootstrap .... dynamic import, runs last
   ═══════════════════════════════════════════════════════════════════════════ */

/* ── 1. Storage layer ───────────────────────────────────────────────────── */
// ─── UNIVERSAL CLOUD AUTO-SYNC PERSISTENCE LAYER ───
window._pendingFirebaseChanges = {};

function getActiveUID() {
  if (window.currentUserUID) return window.currentUserUID;
  if (window.FirebaseAuth && window.FirebaseAuth.auth && window.FirebaseAuth.auth.currentUser) {
    return window.FirebaseAuth.auth.currentUser.uid;
  }
  let localUid = localStorage.getItem('resell_firebase_uid');
  if (!localUid) {
    localUid = 'user_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
    localStorage.setItem('resell_firebase_uid', localUid);
  }
  return localUid;
}

window.syncChangeToFirebase = async (key, value) => {
  const uid = getActiveUID();
  if (!window.db) {
    window._pendingFirebaseChanges[key] = value;
    console.log(`[Firebase Auto-Sync] Queued '${key}' for UID: ${uid} (waiting for Firestore initialization)`);
    return;
  }

  try {
    const payload = {
      [key]: value,
      lastUpdated: new Date().toISOString()
    };
    // Provide standardized keys in the user document
    if (key === 'quotes') payload.savedQuotes = value;
    if (key === 'orders') payload.orders = value;
    if (key === 'addresses') payload.addresses = value;
    if (key === 'user') payload.profile = value;
    if (key === 'cartItems') payload.cartItems = value;
    if (key === 'messages') payload.advisorChat = value;

    // Save to users/{uid}
    await window.db.collection('users').doc(uid).set(payload, { merge: true });

    // Also mirror specific tables for easy Firebase Console inspection
    if (key === 'cartItems') {
      await window.db.collection('carts').doc(uid).set({
        uid,
        cartItems: value,
        cartCount: Array.isArray(value) ? value.length : 0,
        lastUpdated: new Date().toISOString()
      }, { merge: true });
    }
    if (key === 'orders') {
      await window.db.collection('orders_activity').doc(uid).set({
        uid,
        orders: value,
        lastUpdated: new Date().toISOString()
      }, { merge: true });
    }

    console.log(`✓ [Firebase Auto-Sync] Saved '${key}' to Firestore for UID: ${uid}`, value);
  } catch (err) {
    console.warn(`[Firebase Auto-Sync] Error saving '${key}' to Firestore:`, err);
  }
};

window.DB = {
  get: (k, def) => {
    try {
      const v = localStorage.getItem('resell_db_' + k);
      return v ? JSON.parse(v) : def;
    } catch(e) { return def; }
  },
  setLocal: (k, v) => {
    try {
      localStorage.setItem('resell_db_' + k, JSON.stringify(v));
    } catch(e) {}
  },
  set: (k, v) => {
    try {
      localStorage.setItem('resell_db_' + k, JSON.stringify(v));
    } catch(e) {}

    // Automatically synchronize EVERY change a user makes directly to Firebase Firestore
    if (typeof window.syncChangeToFirebase === 'function') {
      window.syncChangeToFirebase(k, v);
    }
  }
};

/* ── Activity clock ──────────────────────────────────────────────────────
   One source of truth for "is anyone actually doing anything". Every
   decorative loop on the page subscribes to it and ends its own rAF chain
   when the clock goes quiet, rather than each keeping a permanent loop of
   its own and deciding per frame that there is nothing to do. A frame that
   is never scheduled costs nothing at all; a frame that is scheduled and
   returns early still costs a full render pipeline run, because the browser
   has no way to know the callback did nothing.

   The practical effect is that an unattended tab renders zero frames a
   second instead of one per vsync. Any real input restores it within a
   frame, so nothing is lost but the animation nobody was watching. */
window.Activity = (function () {
  const IDLE_MS = 3000;
  let until = 0, timer = 0;
  const subs = [];
  /* The JS loops can only stop themselves. The looping CSS decor cannot —
     an `animation: ... infinite` runs the render pipeline every vsync for
     the life of the page whatever script does — so going idle also parks
     it, and waking unparks it. This is the half that actually decides what
     an unattended tab costs. */
  function goIdle() { document.body.classList.add('idle'); }

  /* A second, much shorter channel, for the things that should track the
     page moving rather than the reader being present. Scroll events fire
     continuously through a gesture and through momentum, so "still" is just
     a short grace period after the last one — long enough to bridge the gaps
     between events, short enough that stopping reads as immediate. */
  const SCROLL_STOP_MS = 150;
  let scrollUntil = 0;
  const scrollSubs = [];
  function pokeScroll() {
    const wasStill = performance.now() > scrollUntil;
    scrollUntil = performance.now() + SCROLL_STOP_MS;
    if (wasStill) for (let i = 0; i < scrollSubs.length; i++) { try { scrollSubs[i](); } catch (e) {} }
  }
  window.addEventListener('scroll', pokeScroll, { passive: true });

  function poke() {
    const wasIdle = performance.now() > until;
    until = performance.now() + IDLE_MS;
    clearTimeout(timer);
    timer = setTimeout(goIdle, IDLE_MS);
    if (wasIdle) {
      document.body.classList.remove('idle');
      for (let i = 0; i < subs.length; i++) { try { subs[i](); } catch (e) {} }
    }
  }
  ['pointermove','pointerdown','wheel','keydown','touchstart','touchmove','scroll','resize']
    .forEach(t => window.addEventListener(t, poke, { passive: true }));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poke(); });
  poke();
  return {
    active: () => !document.hidden && performance.now() <= until,
    onWake: f => subs.push(f),
    poke: poke,
    /* True only while the page is actually moving. */
    scrolling: () => !document.hidden && performance.now() <= scrollUntil,
    onScrollStart: f => scrollSubs.push(f)
  };
})();

/* ── Low-end gate ────────────────────────────────────────────────────────
   Measured, the desktop decor costs about the same per frame whatever it is
   running on — which a fast machine absorbs and a slow one does not. Rather
   than degrade everything for everybody, a machine that reports four cores
   or less (or 4GB or less) is told to skip the heaviest layers outright:
   the glyph ribbon does not initialise, and the canopy holds a still
   gradient instead of panning one. Both are pure decoration; nothing about
   the page's meaning depends on either. */
(function () {
  const cores = navigator.hardwareConcurrency || 8;
  const mem   = navigator.deviceMemory || 8;
  if (cores <= 4 || mem <= 4) document.documentElement.classList.add('lowfi');
})();

// CLEAN DEFAULT STATE

/* ── 2. Clean default state & session seed ─────────────────────────────── */

window.setCleanDefaultState = function() {
  window.DB.set('user', { 
    name: 'Guest User', 
    email: 'guest@resell.com', 
    city: 'Bhatpara, WB', 
    photoURL: '', 
    isLoggedIn: false 
  });
  window.DB.set('quotes', []);
  window.DB.set('orders', []);
  window.DB.set('addresses', []);
  renderDatabaseUI();
};

const S = {
  page: 'home',
  mode: 'seller',
  cartItems: [],
  pdpId: 3,                 // matches the PDP's static markup until openPDP() runs
  currentQuotedModel: '',
  chartInst: null,
  tearingDown: false,       // guards runDisassembly() while the separation plays
  // Per-component condition answers, keyed by GRADE_GROUPS[].key. Seeded from
  // the first (best) option of each group by resetSellAndDisassembleToDefault.
  grades: {}
};
// ─── RESET SELL & DISASSEMBLE TO CLEAN DEFAULT ───
function resetSellAndDisassembleToDefault() {
  // Reassemble the phone: no .exploded.
  const phone = document.getElementById('phone-explode');
  if (phone) phone.classList.remove('exploded');
  if (Teardown3D.ready) Teardown3D.assemble();
  const hint = document.getElementById('explode-hint');
  if (hint) hint.textContent = 'Grade the components, then run the teardown to separate and price every part.';

  // Reset status badge
  const disBadge = document.getElementById('dis-badge');
  if (disBadge) {
    disBadge.textContent = 'Ready to Analyze';
    disBadge.className = 'text-xs font-bold px-2.5 py-1 rounded-full bg-slate-100 text-slate-600';
  }

  // Part labels go back to zero; they only carry figures once a teardown runs.
  EXPLODE_PARTS.forEach(([, key]) => setPartValue(key, '₹0'));

  const bomAgeLabel = document.getElementById('bom-age-label');
  if (bomAgeLabel) bomAgeLabel.textContent = 'Estimate only — run the teardown to lock this quote';

  // Grading answers go back to mint, which is what the pricing window prices.
  S.tearingDown = false;
  S.grades = defaultGrades();
  renderGradeCards();
  refreshGradeEstimate();

  // Render neutral initial chart
  renderTrendChartRealistic('realme', 0.60, 36);
}

// ─── FIREBASE AUTH HANDLERS ───
window.triggerFirebaseGoogleLogin = async () => {
  if (window.FirebaseAuth) {
    try {
      await window.FirebaseAuth.signInWithGoogle();
    } catch (e) {
      console.warn("Using local auth profile fallback");
    }
  } else {
    promptLocalAuth();
  }
};

window.triggerFirebaseSignOut = async () => {
  if (window.FirebaseAuth) {
    await window.FirebaseAuth.signOutUser();
  } else {
    window.handleFirebaseUserLogout();
  }
};

window.handleFirebaseUserLogin = (user) => {
  const name = user.displayName || (user.email ? user.email.split('@')[0] : 'Gourab Das');
  const email = user.email || 'user@gmail.com';
  const photo = user.photoURL || '';

  window.DB.set('user', { name, email, city: 'Bhatpara, WB', photoURL: photo, isLoggedIn: true });
  
  document.getElementById('auth-label').textContent = name.split(' ')[0];
  if (photo) {
    const navImg = document.getElementById('nav-user-photo');
    navImg.src = photo;
    navImg.classList.remove('hidden');
    document.getElementById('nav-google-icon').classList.add('hidden');
    
    const profImg = document.getElementById('prof-avatar-img');
    profImg.src = photo;
    profImg.classList.remove('hidden');
    document.getElementById('prof-avatar-icon').classList.add('hidden');
  }

  renderDatabaseUI();
  toast(`✓ Authenticated via Firebase: ${name}`);
};

window.handleFirebaseUserLogout = () => {
  window.setCleanDefaultState();
  document.getElementById('auth-label').textContent = 'Sign in with Google';
  document.getElementById('nav-user-photo').classList.add('hidden');
  document.getElementById('nav-google-icon').classList.remove('hidden');
  document.getElementById('prof-avatar-img').classList.add('hidden');
  document.getElementById('prof-avatar-icon').classList.remove('hidden');
  resetSellAndDisassembleToDefault();
  toast('Signed out. Defaults restored.');
};

window.handleFirebaseAuthFallback = (err) => {
  console.log("Firebase popup domain note:", err.message);
  const manualName = prompt("Firebase Auth Notice (Authorized Domain): Enter your name to authenticate session locally:", "Gourab Das");
  if (manualName) {
    const mockUser = {
      displayName: manualName,
      email: manualName.toLowerCase().replace(/ /g, '.') + "@gmail.com",
      photoURL: ""
    };
    window.handleFirebaseUserLogin(mockUser);
  }
};

function promptLocalAuth() {
  const n = prompt("Enter your Name for Google Login:", "Gourab Das");
  if (n) {
    window.handleFirebaseUserLogin({ displayName: n, email: n.toLowerCase().replace(/ /g, '.') + "@gmail.com", photoURL: "" });
  }
}

// ─── 75+ PHONE CATALOG ───

/* ── 3. Catalog constants: brands, BOM, condition multipliers, storefront  */

const BRANDS = {
  realme: [
    'Realme Narzo 60 (128GB)', 'Realme 12 Pro+ (256GB)', 'Realme 11 Pro+ (256GB)', 'Realme 10 Pro+ (128GB)',
    'Realme 9 Pro+ (128GB)', 'Realme 8 Pro (128GB)', 'Realme 7 Pro (128GB)', 'Realme 6 Pro (128GB)',
    'Realme GT 5 Pro (256GB)', 'Realme GT Neo 3 (256GB)', 'Realme C55 (128GB)', 'Realme 1 (2018 Legacy)'
  ],
  apple: [
    'iPhone 15 Pro (128GB)', 'iPhone 15 (128GB)', 'iPhone 14 Pro Max (256GB)', 'iPhone 14 (128GB)',
    'iPhone 13 Pro (256GB)', 'iPhone 13 (128GB)', 'iPhone 12 (64GB)', 'iPhone 11 (64GB)',
    'iPhone XS Max (256GB)', 'iPhone X (256GB)', 'iPhone 8 (64GB)', 'iPhone 7 (32GB)',
    'iPhone 6s (32GB)', 'iPhone 6 (16GB) [2014 Vintage]', 'iPhone 5s (16GB) [2013 Legacy]', 'iPhone 4S (8GB) [2011 Vintage]'
  ],
  samsung: [
    'Galaxy S24 Ultra (256GB)', 'Galaxy S23+ (256GB)', 'Galaxy S23 (128GB)', 'Galaxy S22 Ultra (256GB)',
    'Galaxy S21 FE (128GB)', 'Galaxy S20 (128GB)', 'Galaxy S10+ (128GB)', 'Galaxy S10 (128GB)',
    'Galaxy S9 (128GB)', 'Galaxy S8 (64GB)', 'Galaxy S7 Edge (32GB)', 'Galaxy S6 (32GB) [2015 Legacy]',
    'Galaxy S5 (16GB) [2014 Legacy]', 'Galaxy S4 (16GB) [2013 Vintage]', 'Galaxy S2 (16GB) [2011 Vintage]'
  ],
  google: [
    'Pixel 8 Pro (128GB)', 'Pixel 8 (128GB)', 'Pixel 7a (128GB)', 'Pixel 7 Pro (128GB)',
    'Pixel 6 (128GB)', 'Pixel 5 (128GB)', 'Pixel 4a (128GB)', 'Pixel 3 (64GB) [Vintage]',
    'Pixel 2 XL (128GB) [Legacy]', 'Pixel (2016 Original)', 'Nexus 6P [2015 Legacy]', 'Nexus 5 (16GB) [2013 Legacy]'
  ],
  oneplus: [
    'OnePlus 12 (256GB)', 'OnePlus 11 5G (128GB)', 'OnePlus 10T 5G (128GB)', 'OnePlus 9 Pro (128GB)',
    'OnePlus 8T (128GB)', 'OnePlus 7T (128GB)', 'OnePlus 6T (128GB)', 'OnePlus 5T (64GB) [Vintage]',
    'OnePlus 3T (64GB) [Legacy]', 'OnePlus One (64GB) [2014 Flagship Killer]'
  ],
  xiaomi: [
    'Xiaomi 14 Ultra (256GB)', 'Xiaomi 13 Pro (256GB)', 'Redmi Note 13 Pro (128GB)', 'Redmi Note 12 Pro (128GB)',
    'POCO F5 (128GB)', 'POCO X5 Pro (256GB)', 'Redmi Note 8 Pro (64GB)', 'Redmi Note 4 [2016 Vintage]', 'Mi 3 [2014 Legacy]'
  ],
  oppo: [
    'OPPO Find X7 Ultra', 'OPPO Reno 11 Pro (256GB)', 'OPPO Reno 10 Pro (256GB)', 'OPPO F23 (128GB)', 'OPPO F17 Pro (128GB)', 'OPPO Find 7 [2014 Legacy]'
  ],
  vivo: [
    'Vivo X100 Pro (256GB)', 'Vivo V29 Pro (256GB)', 'iQOO 12 (256GB)', 'Vivo V27 Pro (128GB)', 'Vivo Y21 (64GB)', 'Vivo X5 Max [2014 Legacy]'
  ],
  motorola: [
    'Moto Edge 40 Pro (256GB)', 'Moto G84 (256GB)', 'Moto G73 (128GB)', 'Moto G54 (128GB)', 'Moto G1 [2013 Legacy]', 'Moto X (2013 Original)'
  ],
  nothing: [
    'Nothing Phone (2) (256GB)', 'Nothing Phone (2a) (128GB)', 'Nothing Phone (1) (128GB)'
  ],
  nokia: [
    'Nokia X30 (128GB)', 'Nokia G60 (128GB)', 'Nokia Lumia 1020 [41MP 2013 Vintage]', 'Nokia N9 [2011 Collector]'
  ]
};

const BOM_BASE = {
  realme: { display: 4800, logic: 7800, camera: 3600, battery: 1500, chassis: 900, decay: 0.024 },
  apple: { display: 7200, logic: 11500, camera: 4800, battery: 1850, chassis: 1200, decay: 0.022 },
  samsung: { display: 8100, logic: 12200, camera: 5900, battery: 2100, chassis: 1400, decay: 0.020 },
  google: { display: 8800, logic: 13200, camera: 6900, battery: 2000, chassis: 1400, decay: 0.021 },
  oneplus: { display: 7600, logic: 11900, camera: 5400, battery: 2100, chassis: 1300, decay: 0.023 },
  xiaomi: { display: 5800, logic: 9200, camera: 4200, battery: 1700, chassis: 1000, decay: 0.025 },
  oppo: { display: 5200, logic: 8400, camera: 3900, battery: 1600, chassis: 950, decay: 0.025 },
  vivo: { display: 4900, logic: 7600, camera: 3700, battery: 1500, chassis: 900, decay: 0.026 },
  motorola: { display: 4200, logic: 6800, camera: 3200, battery: 1400, chassis: 800, decay: 0.024 },
  nothing: { display: 6200, logic: 9800, camera: 4400, battery: 1800, chassis: 1100, decay: 0.023 },
  nokia: { display: 3800, logic: 5900, camera: 2800, battery: 1200, chassis: 700, decay: 0.025 }
};

// ─── TIERED BASE PRICING DICTIONARY & COMPONENT DECOMPOSITION ───
// Flagship Tier: Rs. 80,000 to Rs. 1,30,000 (iPhone Pro models, Samsung Ultra)
// Mid-Range Tier: Rs. 30,000 to Rs. 50,000 (OnePlus, Pixel, standard Samsung/Oppo/Vivo)
// Budget / Legacy Tier: Rs. 5,000 to Rs. 15,000 (Realme C series, vintage 10-year devices)
const MODEL_MSRP = {
  // Flagship Tier (Rs. 80,000 to Rs. 1,30,000)
  'iPhone 16 Pro Max (256GB)': 130000,
  'iPhone 16 Pro (256GB)': 129900,
  'iPhone 16 Pro (128GB)': 119900,
  'iPhone 16 (128GB)': 79900,
  'iPhone 15 Pro (128GB)': 124900,
  'iPhone 15 Plus (128GB)': 89900,
  'iPhone 15 (128GB)': 79900,
  'iPhone 14 Pro Max (256GB)': 128900,
  'iPhone 14 Plus (128GB)': 79900,
  'iPhone 14 (128GB)': 69900,
  'iPhone 13 Pro (256GB)': 109900,
  'Galaxy Z Fold 6 (256GB)': 130000,
  'Galaxy Z Flip 6 (256GB)': 99999,
  'Galaxy S24 Ultra (256GB)': 129999,
  'Galaxy S24+ (256GB)': 99999,
  'Galaxy S23+ (256GB)': 84999,
  'Galaxy S22 Ultra (256GB)': 89999,
  'Pixel 9 Pro XL (128GB)': 124999,
  'Pixel Fold (256GB)': 130000,
  'Pixel 8 Pro (128GB)': 106999,
  'OnePlus Open (512GB)': 130000,
  'Xiaomi 14 Ultra (256GB)': 99999,
  'OPPO Find X7 Ultra': 89999,
  'Vivo X100 Pro (256GB)': 89999,
  'Moto Razr 50 Ultra (256GB)': 99999,

  // Mid-Range Tier (Rs. 30,000 to Rs. 50,000)
  'iPhone 13 (128GB)': 49900,
  'iPhone 12 (64GB)': 39900,
  'iPhone 12 mini (64GB)': 34900,
  'iPhone 11 (64GB)': 31900,
  'iPhone SE (3rd Gen) (64GB)': 32900,
  'iPhone XS Max (256GB)': 38000,
  'iPhone X (256GB)': 30000,
  'Galaxy S24 (128GB)': 49999,
  'Galaxy S23 (128GB)': 48999,
  'Galaxy S21 FE (128GB)': 39999,
  'Galaxy A55 5G (128GB)': 39999,
  'Galaxy A35 5G (128GB)': 30999,
  'Galaxy S20 (128GB)': 32000,
  'Pixel 9 (128GB)': 49999,
  'Pixel 8 (128GB)': 49999,
  'Pixel 8a (128GB)': 48999,
  'Pixel 7 Pro (128GB)': 49999,
  'Pixel 7a (128GB)': 43999,
  'Pixel 6 (128GB)': 32000,
  'OnePlus 12 (256GB)': 49999,
  'OnePlus 12R (128GB)': 39999,
  'OnePlus 11 5G (128GB)': 49999,
  'OnePlus 10T 5G (128GB)': 44999,
  'OnePlus Nord 4 (128GB)': 32999,
  'OnePlus 9 Pro (128GB)': 38000,
  'Xiaomi 14 (128GB)': 49999,
  'Xiaomi 13 Pro (256GB)': 49999,
  'POCO F6 5G (256GB)': 31999,
  'Redmi Note 13 Pro+ (256GB)': 31999,
  'Realme GT 6 (256GB)': 40999,
  'Realme GT 5 Pro (256GB)': 42999,
  'Realme GT Neo 3 (256GB)': 36999,
  'Vivo X100 (256GB)': 49999,
  'iQOO 12 (256GB)': 49999,
  'iQOO Neo 9 Pro (256GB)': 35999,
  'Vivo V29 Pro (256GB)': 39999,
  'Vivo V27 Pro (128GB)': 32999,
  'OPPO Reno 12 Pro (256GB)': 36999,
  'OPPO Reno 11 Pro (256GB)': 39999,
  'OPPO Reno 10 Pro (256GB)': 34999,
  'Moto Edge 50 Pro (256GB)': 35999,
  'Moto Edge 40 Pro (256GB)': 49999,
  'Nothing Phone (2) (256GB)': 44999,
  'Nokia X30 (128GB)': 36999,

  // Budget / Legacy Tier (Rs. 5,000 to Rs. 15,000)
  'Realme C55 (128GB)': 11999,
  'Realme C53 (64GB)': 9999,
  'Realme 12 5G (128GB)': 14999,
  'Realme Narzo 60 (128GB)': 14999,
  'Realme 10 Pro+ (128GB)': 14999,
  'Realme 11 Pro+ (256GB)': 14999,
  'Realme P1 Pro (128GB)': 14999,
  'Realme 9 Pro+ (128GB)': 13999,
  'Realme 8 Pro (128GB)': 11999,
  'Realme 7 Pro (128GB)': 9999,
  'Realme 6 Pro (128GB)': 8999,
  'Realme 1 (2018 Legacy)': 5000,
  'Redmi 13C 5G (128GB)': 10999,
  'POCO F5 (128GB)': 14999,
  'POCO X5 Pro (256GB)': 13999,
  'Redmi Note 13 Pro (128GB)': 14999,
  'Redmi Note 12 Pro (128GB)': 13999,
  'Redmi Note 8 Pro (64GB)': 8000,
  'Redmi Note 4 [2016 Vintage]': 5500,
  'Mi 3 [2014 Legacy]': 5000,
  'Galaxy M34 5G (128GB)': 14999,
  'Galaxy S10+ (128GB)': 14999,
  'Galaxy S10 (128GB)': 12999,
  'Galaxy S9 (128GB)': 9999,
  'Galaxy S8 (64GB)': 8000,
  'Galaxy S7 Edge (32GB)': 6500,
  'Galaxy S6 (32GB) [2015 Legacy]': 5500,
  'Galaxy S5 (16GB) [2014 Legacy]': 5000,
  'Galaxy S4 (16GB) [2013 Vintage]': 5000,
  'Galaxy S2 (16GB) [2011 Vintage]': 5000,
  'iPhone 8 (64GB)': 14999,
  'iPhone 7 (32GB)': 11999,
  'iPhone 6s (32GB)': 9999,
  'iPhone 6 (16GB) [2014 Vintage]': 7500,
  'iPhone 5s (16GB) [2013 Legacy]': 6000,
  'iPhone 4S (8GB) [2011 Vintage]': 5000,
  'Pixel 5 (128GB)': 14999,
  'Pixel 4a (128GB)': 12999,
  'Pixel 3 (64GB) [Vintage]': 9000,
  'Pixel 2 XL (128GB) [Legacy]': 7500,
  'Pixel (2016 Original)': 6000,
  'Nexus 6P [2015 Legacy]': 5500,
  'Nexus 5 (16GB) [2013 Legacy]': 5000,
  'OnePlus 8T (128GB)': 14999,
  'OnePlus 7T (128GB)': 12999,
  'OnePlus 6T (128GB)': 10999,
  'OnePlus 5T (64GB) [Vintage]': 8000,
  'OnePlus 3T (64GB) [Legacy]': 6000,
  'OnePlus One (64GB) [2014 Flagship Killer]': 5000,
  'OnePlus Nord CE 4 (128GB)': 14999,
  'Vivo T3 5G (128GB)': 14999,
  'Vivo Y21 (64GB)': 9999,
  'Vivo X5 Max [2014 Legacy]': 5000,
  'OPPO F25 Pro (128GB)': 14999,
  'OPPO F23 (128GB)': 12999,
  'OPPO F17 Pro (128GB)': 9999,
  'OPPO Find 7 [2014 Legacy]': 5000,
  'Moto G84 (256GB)': 14999,
  'Moto G73 (128GB)': 13999,
  'Moto G64 5G (128GB)': 12999,
  'Moto G54 (128GB)': 11999,
  'Moto G1 [2013 Legacy]': 5000,
  'Moto X (2013 Original)': 5000,
  'Nothing Phone (2a) (128GB)': 14999,
  'Nothing Phone (1) (128GB)': 14999,
  'CMF Phone 1 (128GB)': 14999,
  'Nokia G60 (128GB)': 14999,
  'Nokia Lumia 1020 [41MP 2013 Vintage]': 8000,
  'Nokia N9 [2011 Collector]': 6000
};

// Component-level BOM weights summing to exactly 100%
const COMPONENT_WEIGHTS = {
  logic: 0.38,   // Logic board: 38%
  display: 0.28, // Display panel: 28%
  camera: 0.18,  // Camera module: 18%
  battery: 0.08, // Battery cell: 8%
  chassis: 0.08  // Chassis & frame: 8%
};

function getTierDecayParams(msrp) {
  if (msrp >= 80000) return { decay: 0.012, retention: 0.78 }; // Flagship: Rs. 80,000 - Rs. 1,30,000
  if (msrp >= 30000) return { decay: 0.013, retention: 0.76 }; // Mid-range: Rs. 30,000 - Rs. 50,000
  return { decay: 0.014, retention: 0.74 };                    // Budget: Rs. 5,000 - Rs. 15,000
}

function getModelBOMBase(model, brand) {
  const msrp = MODEL_MSRP[model] || (brand === 'apple' ? 85000 : (brand === 'realme' ? 12000 : 35000));
  const { decay } = getTierDecayParams(msrp);
  return {
    msrp: msrp,
    decay: decay,
    logic: Math.round(msrp * 0.38),
    display: Math.round(msrp * 0.28),
    camera: Math.round(msrp * 0.18),
    battery: Math.round(msrp * 0.08),
    chassis: Math.round(msrp * 0.08)
  };
}

const COND_MULT = { flawless: 1.0, good: 0.85, cracked: 0.60, dead: 0.25 };

// Store Catalog
const STORE_ITEMS = [
  { id: 1, type: 'dev', brand: 'apple', series: 'flagship', title: 'iPhone 15 Pro (128GB)', sub: 'Natural Titanium · Batt 98%', grade: 'A+', price: 84999, orig: 119900, icon: 'fa-brands fa-apple' },
  { id: 2, type: 'dev', brand: 'apple', series: 'flagship', title: 'iPhone 14 Pro Max (256GB)', sub: 'Space Black · Batt 94%', grade: 'A+', price: 69999, orig: 99900, icon: 'fa-brands fa-apple' },
  { id: 3, type: 'dev', brand: 'apple', series: 'midrange', title: 'iPhone 13 (128GB)', sub: 'Midnight · Batt 93%', grade: 'A+', price: 29499, orig: 38000, icon: 'fa-brands fa-apple' },
  { id: 4, type: 'dev', brand: 'apple', series: 'midrange', title: 'iPhone 11 (64GB)', sub: 'Black · Batt 87%', grade: 'A', price: 16499, orig: 24000, icon: 'fa-brands fa-apple' },
  { id: 5, type: 'dev', brand: 'apple', series: 'vintage', title: 'iPhone 6 (16GB) [2014 Vintage]', sub: 'Silver · Collector OEM', grade: 'B+', price: 4999, orig: 9000, icon: 'fa-brands fa-apple' },

  { id: 6, type: 'dev', brand: 'samsung', series: 'flagship', title: 'Galaxy S24 Ultra (256GB)', sub: 'Titanium Gray · Batt 99%', grade: 'A+', price: 79999, orig: 109999, icon: 'fa-solid fa-mobile-screen' },
  { id: 7, type: 'dev', brand: 'samsung', series: 'flagship', title: 'Galaxy S23+ (256GB)', sub: 'Phantom Black · Batt 95%', grade: 'A+', price: 42999, orig: 56000, icon: 'fa-solid fa-mobile-screen' },
  { id: 8, type: 'dev', brand: 'samsung', series: 'midrange', title: 'Galaxy S21 FE (128GB)', sub: 'Graphite · Batt 91%', grade: 'A', price: 22999, orig: 31000, icon: 'fa-solid fa-mobile-screen' },
  { id: 9, type: 'dev', brand: 'samsung', series: 'vintage', title: 'Galaxy S5 (16GB) [2014 Legacy]', sub: 'Charcoal Black · 2014 Classic', grade: 'B', price: 3999, orig: 9000, icon: 'fa-solid fa-mobile-screen' },

  { id: 10, type: 'dev', brand: 'google', series: 'flagship', title: 'Pixel 8 Pro (128GB)', sub: 'Obsidian · Batt 92%', grade: 'A+', price: 38499, orig: 52000, icon: 'fa-brands fa-google' },
  { id: 11, type: 'dev', brand: 'google', series: 'midrange', title: 'Pixel 7a (128GB)', sub: 'Sea · Batt 91%', grade: 'A', price: 24999, orig: 34000, icon: 'fa-brands fa-google' },
  { id: 12, type: 'dev', brand: 'google', series: 'vintage', title: 'Nexus 5 (16GB) [2013 Legacy]', sub: 'Black · Android Pioneer', grade: 'B', price: 2999, orig: 7000, icon: 'fa-brands fa-google' },

  { id: 13, type: 'dev', brand: 'oneplus', series: 'flagship', title: 'OnePlus 12 (256GB)', sub: 'Silky Black · Batt 97%', grade: 'A+', price: 44999, orig: 64999, icon: 'fa-solid fa-mobile' },
  { id: 14, type: 'dev', brand: 'oneplus', series: 'midrange', title: 'OnePlus 11 5G (128GB)', sub: 'Titan Black · Batt 91%', grade: 'A', price: 27999, orig: 36000, icon: 'fa-solid fa-mobile' },
  { id: 15, type: 'dev', brand: 'oneplus', series: 'vintage', title: 'OnePlus One (64GB) [2014 Legacy]', sub: 'Sandstone Black · 2014', grade: 'B', price: 2499, orig: 7000, icon: 'fa-solid fa-mobile' },

  { id: 16, type: 'dev', brand: 'realme', series: 'midrange', title: 'Realme Narzo 60 (128GB)', sub: 'Mars Orange · Batt 93%', grade: 'A', price: 11999, orig: 17999, icon: 'fa-solid fa-mobile' },
  { id: 17, type: 'dev', brand: 'realme', series: 'midrange', title: 'Realme 11 Pro+ (256GB)', sub: 'Sunrise Beige · Batt 94%', grade: 'A', price: 23999, orig: 31000, icon: 'fa-solid fa-mobile' },

  // Smartphone Selling Value Catalog (50 Models)
  { id: 201, type: 'dev', brand: 'apple', series: 'flagship', title: 'Apple iPhone 16 Pro', sub: 'Desert Titanium · Batt 99% · Certified', grade: 'A+', price: 81950, orig: 119900, icon: 'fa-brands fa-apple' },
  { id: 202, type: 'dev', brand: 'apple', series: 'flagship', title: 'Apple iPhone 15 Pro Max', sub: 'Natural Titanium · Batt 96% · Certified', grade: 'A+', price: 74399, orig: 114900, icon: 'fa-brands fa-apple' },
  { id: 203, type: 'dev', brand: 'apple', series: 'flagship', title: 'Apple iPhone 15', sub: 'Black · Batt 95% · Certified', grade: 'A+', price: 44999, orig: 69900, icon: 'fa-brands fa-apple' },
  { id: 204, type: 'dev', brand: 'apple', series: 'midrange', title: 'Apple iPhone 14', sub: 'Midnight · Batt 93% · Certified', grade: 'A', price: 35999, orig: 54900, icon: 'fa-brands fa-apple' },
  { id: 205, type: 'dev', brand: 'apple', series: 'midrange', title: 'Apple iPhone 13', sub: 'Starlight · Batt 91% · Certified', grade: 'A', price: 29499, orig: 44900, icon: 'fa-brands fa-apple' },
  { id: 206, type: 'dev', brand: 'apple', series: 'midrange', title: 'Apple iPhone 12', sub: 'Blue · Batt 89% · Certified', grade: 'A', price: 21999, orig: 34900, icon: 'fa-brands fa-apple' },

  { id: 207, type: 'dev', brand: 'samsung', series: 'flagship', title: 'Samsung Galaxy S24 Ultra 5G', sub: 'Titanium Gray · Batt 98% · S-Pen', grade: 'A+', price: 75199, orig: 109999, icon: 'fa-solid fa-mobile-screen' },
  { id: 208, type: 'dev', brand: 'samsung', series: 'flagship', title: 'Samsung Galaxy S23 Ultra 5G', sub: 'Phantom Black · Batt 95% · S-Pen', grade: 'A+', price: 54999, orig: 84999, icon: 'fa-solid fa-mobile-screen' },
  { id: 209, type: 'dev', brand: 'samsung', series: 'flagship', title: 'Samsung Galaxy S22 Ultra 5G', sub: 'Burgundy · Batt 92% · S-Pen', grade: 'A+', price: 43699, orig: 69999, icon: 'fa-solid fa-mobile-screen' },
  { id: 210, type: 'dev', brand: 'samsung', series: 'flagship', title: 'Samsung Galaxy S23 5G', sub: 'Cream · Batt 94% · Certified', grade: 'A+', price: 33999, orig: 54999, icon: 'fa-solid fa-mobile-screen' },
  { id: 211, type: 'dev', brand: 'samsung', series: 'midrange', title: 'Samsung Galaxy S21 FE 5G', sub: 'Olive · Batt 90% · Certified', grade: 'A', price: 18499, orig: 29999, icon: 'fa-solid fa-mobile-screen' },
  { id: 212, type: 'dev', brand: 'samsung', series: 'midrange', title: 'Samsung Galaxy A54 5G', sub: 'Awesome Graphite · Batt 92% · Certified', grade: 'A', price: 17999, orig: 26999, icon: 'fa-solid fa-mobile-screen' },

  { id: 213, type: 'dev', brand: 'google', series: 'flagship', title: 'Google Pixel 8 Pro', sub: 'Obsidian · Batt 95% · Tensor G3', grade: 'A+', price: 43099, orig: 69999, icon: 'fa-brands fa-google' },
  { id: 214, type: 'dev', brand: 'google', series: 'flagship', title: 'Google Pixel 8', sub: 'Hazel · Batt 94% · Tensor G3', grade: 'A+', price: 31999, orig: 52999, icon: 'fa-brands fa-google' },
  { id: 215, type: 'dev', brand: 'google', series: 'midrange', title: 'Google Pixel 7 Pro', sub: 'Snow · Batt 91% · Tensor G2', grade: 'A', price: 28499, orig: 46999, icon: 'fa-brands fa-google' },
  { id: 216, type: 'dev', brand: 'google', series: 'midrange', title: 'Google Pixel 7a', sub: 'Charcoal · Batt 91% · Certified', grade: 'A', price: 20999, orig: 32999, icon: 'fa-brands fa-google' },
  { id: 217, type: 'dev', brand: 'google', series: 'midrange', title: 'Google Pixel 6a', sub: 'Chalk · Batt 89% · Certified', grade: 'A', price: 15999, orig: 24999, icon: 'fa-brands fa-google' },

  { id: 218, type: 'dev', brand: 'oneplus', series: 'flagship', title: 'OnePlus 12 5G', sub: 'Flowy Emerald · Batt 97% · SD 8 Gen 3', grade: 'A+', price: 40999, orig: 64999, icon: 'fa-solid fa-mobile' },
  { id: 219, type: 'dev', brand: 'oneplus', series: 'flagship', title: 'OnePlus 13R 5G', sub: 'Nebula Noir · Batt 98% · Certified', grade: 'A+', price: 33099, orig: 44999, icon: 'fa-solid fa-mobile' },
  { id: 220, type: 'dev', brand: 'oneplus', series: 'midrange', title: 'OnePlus 11 5G', sub: 'Titan Black · Batt 92% · Hasselblad', grade: 'A', price: 27499, orig: 42999, icon: 'fa-solid fa-mobile' },
  { id: 221, type: 'dev', brand: 'oneplus', series: 'midrange', title: 'OnePlus 12R 5G', sub: 'Iron Gray · Batt 95% · 100W SuperVOOC', grade: 'A', price: 25899, orig: 39999, icon: 'fa-solid fa-mobile' },
  { id: 222, type: 'dev', brand: 'oneplus', series: 'midrange', title: 'OnePlus Nord 4 5G', sub: 'Mercurial Silver · Batt 96% · Metal Unibody', grade: 'A', price: 23499, orig: 31999, icon: 'fa-solid fa-mobile' },
  { id: 223, type: 'dev', brand: 'oneplus', series: 'midrange', title: 'OnePlus Nord CE 3 5G', sub: 'Aqua Surge · Batt 91% · Certified', grade: 'A', price: 15499, orig: 22999, icon: 'fa-solid fa-mobile' },

  { id: 224, type: 'dev', brand: 'realme', series: 'midrange', title: 'Realme GT 6T 5G', sub: 'Fluid Silver · Batt 96% · 120Hz LTPO', grade: 'A+', price: 21499, orig: 30999, icon: 'fa-solid fa-mobile' },
  { id: 225, type: 'dev', brand: 'realme', series: 'midrange', title: 'Realme 12 Pro+ 5G', sub: 'Submarine Blue · Batt 94% · Periscope', grade: 'A', price: 18999, orig: 28999, icon: 'fa-solid fa-mobile' },
  { id: 226, type: 'dev', brand: 'realme', series: 'midrange', title: 'Realme 11 Pro 5G', sub: 'Astral Black · Batt 92% · Curved AMOLED', grade: 'A', price: 14999, orig: 22999, icon: 'fa-solid fa-mobile' },
  { id: 227, type: 'dev', brand: 'realme', series: 'midrange', title: 'Realme Narzo 60 5G', sub: 'Mars Orange · Batt 93% · 90Hz AMOLED', grade: 'A', price: 11999, orig: 17999, icon: 'fa-solid fa-mobile' },
  { id: 228, type: 'dev', brand: 'realme', series: 'midrange', title: 'Realme C21Y', sub: 'Cross Black · Batt 89% · Certified', grade: 'B+', price: 8999, orig: 11999, icon: 'fa-solid fa-mobile' },

  { id: 229, type: 'dev', brand: 'xiaomi', series: 'flagship', title: 'Xiaomi 14', sub: 'Jade Green · Batt 96% · Leica Optics', grade: 'A+', price: 38999, orig: 59999, icon: 'fa-solid fa-mobile-screen' },
  { id: 230, type: 'dev', brand: 'xiaomi', series: 'flagship', title: 'Xiaomi 13 Pro', sub: 'Ceramic Black · Batt 93% · 1" Leica', grade: 'A+', price: 34499, orig: 54999, icon: 'fa-solid fa-mobile-screen' },
  { id: 231, type: 'dev', brand: 'xiaomi', series: 'midrange', title: 'Redmi Note 13 Pro+ 5G', sub: 'Fusion Purple · Batt 95% · 200MP OIS', grade: 'A', price: 19499, orig: 28999, icon: 'fa-solid fa-mobile-screen' },
  { id: 232, type: 'dev', brand: 'xiaomi', series: 'midrange', title: 'Redmi Note 12 Pro 5G', sub: 'Stardust Purple · Batt 91% · AMOLED', grade: 'A', price: 13999, orig: 21999, icon: 'fa-solid fa-mobile-screen' },
  { id: 233, type: 'dev', brand: 'xiaomi', series: 'midrange', title: 'Redmi Note 11', sub: 'Horizon Blue · Batt 88% · Certified', grade: 'B+', price: 9999, orig: 14999, icon: 'fa-solid fa-mobile-screen' },
  { id: 234, type: 'dev', brand: 'xiaomi', series: 'midrange', title: 'Xiaomi Redmi Note 8', sub: 'Neptune Blue · Batt 87% · Certified', grade: 'B+', price: 9199, orig: 12999, icon: 'fa-solid fa-mobile-screen' },

  { id: 235, type: 'dev', brand: 'oppo', series: 'midrange', title: 'Oppo Reno 12 Pro 5G', sub: 'Sunset Gold · Batt 96% · AI Portrait', grade: 'A+', price: 23999, orig: 34999, icon: 'fa-solid fa-mobile' },
  { id: 236, type: 'dev', brand: 'oppo', series: 'midrange', title: 'Oppo Reno 11 5G', sub: 'Wave Green · Batt 94% · Telephoto', grade: 'A', price: 18499, orig: 27999, icon: 'fa-solid fa-mobile' },
  { id: 237, type: 'dev', brand: 'oppo', series: 'midrange', title: 'Oppo F25 Pro 5G', sub: 'Lava Red · Batt 93% · 120Hz AMOLED', grade: 'A', price: 15499, orig: 22999, icon: 'fa-solid fa-mobile' },
  { id: 238, type: 'dev', brand: 'oppo', series: 'midrange', title: 'Oppo A78 5G', sub: 'Glowing Black · Batt 91% · Certified', grade: 'A', price: 11499, orig: 16999, icon: 'fa-solid fa-mobile' },
  { id: 239, type: 'dev', brand: 'oppo', series: 'midrange', title: 'Oppo A11K', sub: 'Flowing Silver · Batt 87% · Certified', grade: 'B+', price: 9199, orig: 11999, icon: 'fa-solid fa-mobile' },

  { id: 240, type: 'dev', brand: 'vivo', series: 'flagship', title: 'Vivo X100 5G', sub: 'Asteroid Black · Batt 96% · ZEISS', grade: 'A+', price: 39999, orig: 59999, icon: 'fa-solid fa-mobile-screen' },
  { id: 241, type: 'dev', brand: 'vivo', series: 'flagship', title: 'iQOO 12 5G', sub: 'Legend White · Batt 97% · SD 8 Gen 3', grade: 'A+', price: 35999, orig: 52999, icon: 'fa-solid fa-mobile-screen' },
  { id: 242, type: 'dev', brand: 'vivo', series: 'midrange', title: 'Vivo V30 Pro 5G', sub: 'Andaman Blue · Batt 95% · ZEISS', grade: 'A', price: 25499, orig: 38999, icon: 'fa-solid fa-mobile-screen' },
  { id: 243, type: 'dev', brand: 'vivo', series: 'midrange', title: 'iQOO Neo 7 Pro 5G', sub: 'Fearless Flame · Batt 92% · 120W', grade: 'A', price: 20999, orig: 31999, icon: 'fa-solid fa-mobile-screen' },
  { id: 244, type: 'dev', brand: 'vivo', series: 'midrange', title: 'Vivo T2x 5G', sub: 'Marine Blue · Batt 91% · Certified', grade: 'A', price: 10499, orig: 14999, icon: 'fa-solid fa-mobile-screen' },
  { id: 245, type: 'dev', brand: 'vivo', series: 'midrange', title: 'Vivo Y16', sub: 'Drizzling Gold · Batt 89% · Certified', grade: 'B+', price: 9399, orig: 12499, icon: 'fa-solid fa-mobile-screen' },

  { id: 246, type: 'dev', brand: 'motorola', series: 'midrange', title: 'Motorola Edge 50 Pro 5G', sub: 'Luxe Lavender · Batt 96% · 144Hz pOLED', grade: 'A+', price: 21499, orig: 31999, icon: 'fa-solid fa-mobile' },
  { id: 247, type: 'dev', brand: 'motorola', series: 'midrange', title: 'Motorola Edge 40 Neo', sub: 'Caneel Bay · Batt 93% · IP68 144Hz', grade: 'A', price: 15999, orig: 22999, icon: 'fa-solid fa-mobile' },
  { id: 248, type: 'dev', brand: 'motorola', series: 'midrange', title: 'Moto G84 5G', sub: 'Viva Magenta · Batt 92% · 120Hz pOLED', grade: 'A', price: 12999, orig: 18999, icon: 'fa-solid fa-mobile' },
  { id: 249, type: 'dev', brand: 'motorola', series: 'midrange', title: 'Moto G54 5G', sub: 'Midnight Blue · Batt 91% · 6000mAh', grade: 'A', price: 10999, orig: 15999, icon: 'fa-solid fa-mobile' },
  { id: 250, type: 'dev', brand: 'motorola', series: 'midrange', title: 'Moto G32', sub: 'Mineral Gray · Batt 89% · Certified', grade: 'B+', price: 8999, orig: 11999, icon: 'fa-solid fa-mobile' },

  // Certified Refurbished Laptops
  { id: 18, type: 'dev', brand: 'apple', series: 'flagship', title: 'MacBook Air 15" M2 (2023)', sub: 'Midnight · 16GB/512GB · Batt 97%', grade: 'A+', price: 79999, orig: 134900, icon: 'fa-solid fa-laptop' },
  { id: 19, type: 'dev', brand: 'dell', series: 'flagship', title: 'Dell XPS 15 (RTX 4070)', sub: 'Platinum · 32GB/1TB OLED · Batt 98%', grade: 'A+', price: 129999, orig: 189990, icon: 'fa-solid fa-laptop' },
  { id: 20, type: 'dev', brand: 'lenovo', series: 'flagship', title: 'ThinkPad X1 Carbon Gen 11', sub: 'Carbon Black · 16GB/512GB · Batt 95%', grade: 'A+', price: 74999, orig: 135000, icon: 'fa-solid fa-laptop' },

  // Harvested OEM Parts (100 Smartphone Components + Laptop OEM)
  { id: 101, type: 'parts', brand: 'apple', series: 'parts', title: 'iPhone 13 OLED Display Panel', sub: 'iPhone 13 · Display · 6.1" Super Retina XDR · Tested', grade: 'OEM', price: 7200, orig: 11500, icon: 'fa-solid fa-desktop' },
  { id: 102, type: 'parts', brand: 'apple', series: 'parts', title: 'A15 Bionic Logic Board (128GB)', sub: 'iPhone 13 · Logic Board · Chip-tested · Clean iCloud', grade: 'OEM', price: 11500, orig: 16000, icon: 'fa-solid fa-microchip' },
  { id: 301, type: 'parts', brand: 'apple', series: 'parts', title: 'iPhone 16 Pro LTPO OLED Display', sub: 'iPhone 16 Pro · Display · 120Hz ProMotion · Original Pull', grade: 'OEM', price: 16650, orig: 24500, icon: 'fa-solid fa-desktop' },
  { id: 302, type: 'parts', brand: 'apple', series: 'parts', title: 'iPhone 15 Pro Max Triple Camera Assembly', sub: 'iPhone 15 Pro Max · Camera · 48MP Main + 5x Telephoto · OIS Tested', grade: 'OEM', price: 10050, orig: 14800, icon: 'fa-solid fa-camera' },
  { id: 303, type: 'parts', brand: 'apple', series: 'parts', title: 'iPhone 15 Dual Rear Camera Module', sub: 'iPhone 15 · Camera · 48MP + 12MP Ultra-Wide · Original Pull', grade: 'OEM', price: 6050, orig: 8900, icon: 'fa-solid fa-camera' },
  { id: 304, type: 'parts', brand: 'apple', series: 'parts', title: 'iPhone 14 TrueDepth Face ID & Front Cam', sub: 'iPhone 14 · Camera / Sensor · 12MP + Dot Projector · Paired Pull', grade: 'OEM', price: 4400, orig: 6500, icon: 'fa-solid fa-camera' },
  { id: 305, type: 'parts', brand: 'apple', series: 'parts', title: 'iPhone 14 Original Li-Ion Battery', sub: 'iPhone 14 · Battery · 3279mAh · Health >92% Tested', grade: 'OEM', price: 2600, orig: 3800, icon: 'fa-solid fa-car-battery' },
  { id: 306, type: 'parts', brand: 'apple', series: 'parts', title: 'iPhone 13 Taptic Engine Vibrator Motor', sub: 'iPhone 13 · Haptics / Audio · Linear Actuator · OEM Pull', grade: 'OEM', price: 1100, orig: 1600, icon: 'fa-solid fa-wave-square' },
  { id: 307, type: 'parts', brand: 'apple', series: 'parts', title: 'iPhone 12 Super Retina XDR Display', sub: 'iPhone 12 · Display · 6.1" OLED · Zero Burn-in', grade: 'OEM', price: 6650, orig: 9800, icon: 'fa-solid fa-desktop' },
  { id: 308, type: 'parts', brand: 'apple', series: 'parts', title: 'iPhone 12 Lightning Charging Port Flex', sub: 'iPhone 12 · Charging / Flex · Mic + Antenna Assembly · OEM', grade: 'OEM', price: 1650, orig: 2400, icon: 'fa-solid fa-plug' },
  { id: 309, type: 'parts', brand: 'apple', series: 'parts', title: 'iPhone 15 Pro Max Back Glass & MagSafe', sub: 'iPhone 15 Pro Max · Housing / Chassis · Natural Titanium Grade · MagSafe Coil', grade: 'OEM', price: 4900, orig: 7200, icon: 'fa-solid fa-mobile-screen-button' },
  { id: 310, type: 'parts', brand: 'apple', series: 'parts', title: 'iPhone 16 Pro LiDAR Scanner & Rear Cam', sub: 'iPhone 16 Pro · Camera / Sensor · ProRAW Tested · Original Pull', grade: 'OEM', price: 9450, orig: 13900, icon: 'fa-solid fa-camera' },
  { id: 103, type: 'parts', brand: 'samsung', series: 'parts', title: 'Galaxy S23 Triple Camera Array', sub: 'Galaxy S23 · Camera · 50MP OIS + Telephoto · Tested', grade: 'OEM', price: 5900, orig: 9000, icon: 'fa-solid fa-camera' },
  { id: 311, type: 'parts', brand: 'samsung', series: 'parts', title: 'Galaxy S24 Ultra Dynamic AMOLED 2X', sub: 'Galaxy S24 Ultra 5G · Display · 6.8" QHD+ 120Hz · With Frame', grade: 'OEM', price: 15300, orig: 22500, icon: 'fa-solid fa-desktop' },
  { id: 312, type: 'parts', brand: 'samsung', series: 'parts', title: 'Galaxy S24 Ultra 200MP Quad Camera Set', sub: 'Galaxy S24 Ultra 5G · Camera · OIS Stabilized · 5x Periscope', grade: 'OEM', price: 10550, orig: 15500, icon: 'fa-solid fa-camera' },
  { id: 313, type: 'parts', brand: 'samsung', series: 'parts', title: 'Galaxy S23 Ultra Motherboard (256GB)', sub: 'Galaxy S23 Ultra 5G · Logic Board · Snapdragon 8 Gen 2 · Unlocked', grade: 'OEM', price: 12600, orig: 18500, icon: 'fa-solid fa-microchip' },
  { id: 314, type: 'parts', brand: 'samsung', series: 'parts', title: 'Galaxy S23 Ultra S-Pen & Digitizer Flex', sub: 'Galaxy S23 Ultra 5G · Sensor / Input · Bluetooth Low Energy · OEM Pull', grade: 'OEM', price: 2300, orig: 3400, icon: 'fa-solid fa-fingerprint' },
  { id: 315, type: 'parts', brand: 'samsung', series: 'parts', title: 'Galaxy S22 Ultra 5000mAh OEM Battery', sub: 'Galaxy S22 Ultra 5G · Battery · EB-BS908ABY · Health >90%', grade: 'OEM', price: 2200, orig: 3200, icon: 'fa-solid fa-car-battery' },
  { id: 316, type: 'parts', brand: 'samsung', series: 'parts', title: 'Galaxy S23 Ultrasonic Fingerprint Sensor', sub: 'Galaxy S23 5G · Sensor / Input · Under-Display Module · Tested', grade: 'OEM', price: 1500, orig: 2200, icon: 'fa-solid fa-fingerprint' },
  { id: 317, type: 'parts', brand: 'samsung', series: 'parts', title: 'Galaxy S21 FE Super AMOLED Display', sub: 'Galaxy S21 FE 5G · Display · 6.4" 120Hz · Service Pack Pull', grade: 'OEM', price: 5300, orig: 7800, icon: 'fa-solid fa-desktop' },
  { id: 318, type: 'parts', brand: 'samsung', series: 'parts', title: 'Galaxy A54 5G USB-C Charging Sub-Board', sub: 'Galaxy A54 5G · Charging / Flex · Fast Charge IC + Mic · OEM', grade: 'OEM', price: 1000, orig: 1450, icon: 'fa-solid fa-plug' },
  { id: 319, type: 'parts', brand: 'samsung', series: 'parts', title: 'Galaxy A54 5G 50MP OIS Rear Camera', sub: 'Galaxy A54 5G · Camera · Main + 12MP UW + 5MP Macro', grade: 'OEM', price: 2800, orig: 4100, icon: 'fa-solid fa-camera' },
  { id: 320, type: 'parts', brand: 'samsung', series: 'parts', title: 'Galaxy S22 Ultra Dynamic AMOLED Panel', sub: 'Galaxy S22 Ultra 5G · Display · 6.8" Curved 120Hz · Original Pull', grade: 'OEM', price: 12150, orig: 17900, icon: 'fa-solid fa-desktop' },
  { id: 321, type: 'parts', brand: 'samsung', series: 'parts', title: 'Galaxy S23 Wireless Charging & NFC Coil', sub: 'Galaxy S23 5G · Charging / Flex · Qi Fast Wireless · OEM Pull', grade: 'OEM', price: 1300, orig: 1900, icon: 'fa-solid fa-plug' },
  { id: 322, type: 'parts', brand: 'google', series: 'parts', title: 'Pixel 8 Pro Super Actua LTPO OLED', sub: 'Pixel 8 Pro · Display · 6.7" 120Hz · Original Pull', grade: 'OEM', price: 11400, orig: 16800, icon: 'fa-solid fa-desktop' },
  { id: 323, type: 'parts', brand: 'google', series: 'parts', title: 'Pixel 8 Pro Tensor G3 Motherboard (128GB)', sub: 'Pixel 8 Pro · Logic Board · Titan M2 Security · Unlocked', grade: 'OEM', price: 10350, orig: 15200, icon: 'fa-solid fa-microchip' },
  { id: 324, type: 'parts', brand: 'google', series: 'parts', title: 'Pixel 8 Pro Triple Rear Camera Bar', sub: 'Pixel 8 Pro · Camera · 50MP + 48MP Tele + 48MP UW', grade: 'OEM', price: 7600, orig: 11200, icon: 'fa-solid fa-camera' },
  { id: 325, type: 'parts', brand: 'google', series: 'parts', title: 'Pixel 8 6.2" Actua OLED Display Panel', sub: 'Pixel 8 · Display · 120Hz HDR · Tested Clean', grade: 'OEM', price: 8100, orig: 11900, icon: 'fa-solid fa-desktop' },
  { id: 326, type: 'parts', brand: 'google', series: 'parts', title: 'Pixel 8 4575mAh Original Battery', sub: 'Pixel 8 · Battery · Health >91% · OEM Pull', grade: 'OEM', price: 2100, orig: 3100, icon: 'fa-solid fa-car-battery' },
  { id: 327, type: 'parts', brand: 'google', series: 'parts', title: 'Pixel 7 Pro Curved LTPO AMOLED Screen', sub: 'Pixel 7 Pro · Display · 6.7" QHD+ · Original Pull', grade: 'OEM', price: 8450, orig: 12400, icon: 'fa-solid fa-desktop' },
  { id: 328, type: 'parts', brand: 'google', series: 'parts', title: 'Pixel 7 Pro 5x Periscope Telephoto Cam', sub: 'Pixel 7 Pro · Camera · 48MP OIS Module · Tested', grade: 'OEM', price: 4600, orig: 6800, icon: 'fa-solid fa-camera' },
  { id: 329, type: 'parts', brand: 'google', series: 'parts', title: 'Pixel 7a 64MP Dual Camera Module', sub: 'Pixel 7a · Camera · OIS Main + 13MP Ultra-Wide', grade: 'OEM', price: 3350, orig: 4900, icon: 'fa-solid fa-camera' },
  { id: 330, type: 'parts', brand: 'google', series: 'parts', title: 'Pixel 7a USB-C Port & Bottom Speaker', sub: 'Pixel 7a · Charging / Flex · Sub-Board Assembly · OEM', grade: 'OEM', price: 1200, orig: 1800, icon: 'fa-solid fa-plug' },
  { id: 331, type: 'parts', brand: 'google', series: 'parts', title: 'Pixel 6a 6.1" OLED Display Assembly', sub: 'Pixel 6a · Display · 60Hz FHD+ · Original Pull', grade: 'OEM', price: 4700, orig: 6900, icon: 'fa-solid fa-desktop' },
  { id: 332, type: 'parts', brand: 'google', series: 'parts', title: 'Pixel 6a Google Tensor Logic Board', sub: 'Pixel 6a · Logic Board · 6GB/128GB · Tested Clean', grade: 'OEM', price: 5100, orig: 7500, icon: 'fa-solid fa-microchip' },
  { id: 333, type: 'parts', brand: 'oneplus', series: 'parts', title: 'OnePlus 12 2K ProXDR LTPO AMOLED', sub: 'OnePlus 12 5G · Display · 6.82" 120Hz BOE X1 · Original Pull', grade: 'OEM', price: 10800, orig: 15900, icon: 'fa-solid fa-desktop' },
  { id: 334, type: 'parts', brand: 'oneplus', series: 'parts', title: 'OnePlus 12 Hasselblad Triple Camera', sub: 'OnePlus 12 5G · Camera · 50MP LYT-808 + 64MP Periscope', grade: 'OEM', price: 7350, orig: 10800, icon: 'fa-solid fa-camera' },
  { id: 335, type: 'parts', brand: 'oneplus', series: 'parts', title: 'OnePlus 12 5400mAh Dual-Cell Battery', sub: 'OnePlus 12 5G · Battery · 100W SUPERVOOC Rated · >92%', grade: 'OEM', price: 2300, orig: 3400, icon: 'fa-solid fa-car-battery' },
  { id: 336, type: 'parts', brand: 'oneplus', series: 'parts', title: 'OnePlus 13R 1.5K Flat AMOLED Display', sub: 'OnePlus 13R 5G · Display · 6.78" 120Hz · Original Pull', grade: 'OEM', price: 7750, orig: 11400, icon: 'fa-solid fa-desktop' },
  { id: 337, type: 'parts', brand: 'oneplus', series: 'parts', title: 'OnePlus 11 Snapdragon 8 Gen 2 Board', sub: 'OnePlus 11 5G · Logic Board · 16GB/256GB · Clean IMEI', grade: 'OEM', price: 8700, orig: 12800, icon: 'fa-solid fa-microchip' },
  { id: 338, type: 'parts', brand: 'oneplus', series: 'parts', title: 'OnePlus 11 Alert Slider & Power Flex', sub: 'OnePlus 11 5G · Charging / Flex · 3-Stage Tactile Switch · OEM', grade: 'OEM', price: 750, orig: 1100, icon: 'fa-solid fa-plug' },
  { id: 339, type: 'parts', brand: 'oneplus', series: 'parts', title: 'OnePlus 12R 5500mAh Dual-Cell Battery', sub: 'OnePlus 12R 5G · Battery · BLPA37 · Health >91%', grade: 'OEM', price: 2000, orig: 2950, icon: 'fa-solid fa-car-battery' },
  { id: 340, type: 'parts', brand: 'oneplus', series: 'parts', title: 'OnePlus 12R 50MP IMX890 Main Camera', sub: 'OnePlus 12R 5G · Camera · OIS Stabilized · Original Pull', grade: 'OEM', price: 3150, orig: 4600, icon: 'fa-solid fa-camera' },
  { id: 341, type: 'parts', brand: 'oneplus', series: 'parts', title: 'OnePlus Nord 4 Metal Unibody Chassis', sub: 'OnePlus Nord 4 5G · Housing / Chassis · Mercurial Silver · Complete Frame', grade: 'OEM', price: 2450, orig: 3600, icon: 'fa-solid fa-mobile-screen-button' },
  { id: 342, type: 'parts', brand: 'oneplus', series: 'parts', title: 'OnePlus Nord 4 120Hz OLED Display', sub: 'OnePlus Nord 4 5G · Display · 6.74" Ultra HDR · Tested', grade: 'OEM', price: 5050, orig: 7400, icon: 'fa-solid fa-desktop' },
  { id: 343, type: 'parts', brand: 'oneplus', series: 'parts', title: 'OnePlus Nord CE 3 USB-C Charging Board', sub: 'OnePlus Nord CE 3 5G · Charging / Flex · 80W SUPERVOOC Sub-PCB · OEM', grade: 'OEM', price: 850, orig: 1250, icon: 'fa-solid fa-plug' },
  { id: 104, type: 'parts', brand: 'realme', series: 'parts', title: 'Realme Narzo 60 5000mAh Battery', sub: 'Realme Narzo 60 5G · Battery · Health >90% Tested · BLP927', grade: 'OEM', price: 1500, orig: 2300, icon: 'fa-solid fa-car-battery' },
  { id: 344, type: 'parts', brand: 'realme', series: 'parts', title: 'Realme GT 6T 6000-nit LTPO AMOLED', sub: 'Realme GT 6T 5G · Display · 6.78" 120Hz Curved · Original', grade: 'OEM', price: 5700, orig: 8400, icon: 'fa-solid fa-desktop' },
  { id: 345, type: 'parts', brand: 'realme', series: 'parts', title: 'Realme GT 6T 5500mAh Dual-Cell Pack', sub: 'Realme GT 6T 5G · Battery · 120W SuperVOOC · Health >92%', grade: 'OEM', price: 1850, orig: 2750, icon: 'fa-solid fa-car-battery' },
  { id: 346, type: 'parts', brand: 'realme', series: 'parts', title: 'Realme 12 Pro+ 64MP Periscope Camera', sub: 'Realme 12 Pro+ 5G · Camera · OV64B 3x Optical · OIS Tested', grade: 'OEM', price: 3650, orig: 5400, icon: 'fa-solid fa-camera' },
  { id: 347, type: 'parts', brand: 'realme', series: 'parts', title: 'Realme 12 Pro+ 120Hz Curved OLED', sub: 'Realme 12 Pro+ 5G · Display · 6.7" FHD+ · Original Pull', grade: 'OEM', price: 4850, orig: 7100, icon: 'fa-solid fa-desktop' },
  { id: 348, type: 'parts', brand: 'realme', series: 'parts', title: 'Realme 12 Pro+ Motherboard (8GB/128GB)', sub: 'Realme 12 Pro+ 5G · Logic Board · Snapdragon 7s Gen 2 · Tested', grade: 'OEM', price: 5350, orig: 7900, icon: 'fa-solid fa-microchip' },
  { id: 349, type: 'parts', brand: 'realme', series: 'parts', title: 'Realme 11 Pro 100MP OIS Main Camera', sub: 'Realme 11 Pro 5G · Camera · ProLight Sensor · Original Pull', grade: 'OEM', price: 2450, orig: 3600, icon: 'fa-solid fa-camera' },
  { id: 350, type: 'parts', brand: 'realme', series: 'parts', title: 'Realme 11 Pro Vegan Leather Back Panel', sub: 'Realme 11 Pro 5G · Housing / Chassis · Sunrise Beige · With Camera Ring', grade: 'OEM', price: 1100, orig: 1650, icon: 'fa-solid fa-mobile-screen-button' },
  { id: 351, type: 'parts', brand: 'realme', series: 'parts', title: 'Realme Narzo 60 6.43" Super AMOLED', sub: 'Realme Narzo 60 5G · Display · 90Hz · Fingerprint Compatible', grade: 'OEM', price: 3250, orig: 4800, icon: 'fa-solid fa-desktop' },
  { id: 352, type: 'parts', brand: 'realme', series: 'parts', title: 'Realme C21Y 6.5" IPS LCD Combo', sub: 'Realme C21Y · Display · HD+ · Original Pull Tested', grade: 'OEM', price: 1650, orig: 2400, icon: 'fa-solid fa-desktop' },
  { id: 353, type: 'parts', brand: 'realme', series: 'parts', title: 'Realme C21Y Micro-USB Charging Sub-PCB', sub: 'Realme C21Y · Charging / Flex · Mic + Headphone Jack · OEM', grade: 'OEM', price: 600, orig: 850, icon: 'fa-solid fa-plug' },
  { id: 354, type: 'parts', brand: 'xiaomi', series: 'parts', title: 'Xiaomi 14 1.5K LTPO C8 AMOLED Screen', sub: 'Xiaomi 14 · Display · 6.36" 120Hz · Original Pull', grade: 'OEM', price: 8750, orig: 12900, icon: 'fa-solid fa-desktop' },
  { id: 355, type: 'parts', brand: 'xiaomi', series: 'parts', title: 'Xiaomi 14 Leica 50MP Triple Camera', sub: 'Xiaomi 14 · Camera · Summilux Lens · 3.2x Floating Tele', grade: 'OEM', price: 6650, orig: 9800, icon: 'fa-solid fa-camera' },
  { id: 356, type: 'parts', brand: 'xiaomi', series: 'parts', title: 'Xiaomi 13 Pro 1-Inch IMX989 Camera', sub: 'Xiaomi 13 Pro · Camera · Leica Optics · OIS Tested', grade: 'OEM', price: 6400, orig: 9400, icon: 'fa-solid fa-camera' },
  { id: 357, type: 'parts', brand: 'xiaomi', series: 'parts', title: 'Xiaomi 13 Pro 2K E6 Curved AMOLED', sub: 'Xiaomi 13 Pro · Display · 6.73" 120Hz · Original Pull', grade: 'OEM', price: 9250, orig: 13600, icon: 'fa-solid fa-desktop' },
  { id: 358, type: 'parts', brand: 'xiaomi', series: 'parts', title: 'Redmi Note 13 Pro+ 200MP Triple Cam', sub: 'Redmi Note 13 Pro+ 5G · Camera · ISOCELL HP3 OIS · Original Pull', grade: 'OEM', price: 3050, orig: 4499, icon: 'fa-solid fa-camera' },
  { id: 359, type: 'parts', brand: 'xiaomi', series: 'parts', title: 'Redmi Note 13 Pro+ 1.5K Curved AMOLED', sub: 'Redmi Note 13 Pro+ 5G · Display · 6.67" 120Hz · Gorilla Glass Victus', grade: 'OEM', price: 4700, orig: 6900, icon: 'fa-solid fa-desktop' },
  { id: 360, type: 'parts', brand: 'xiaomi', series: 'parts', title: 'Redmi Note 13 Pro+ USB-C Charging PCB', sub: 'Redmi Note 13 Pro+ 5G · Charging / Flex · 120W HyperCharge Module · OEM', grade: 'OEM', price: 1300, orig: 1899, icon: 'fa-solid fa-plug' },
  { id: 361, type: 'parts', brand: 'xiaomi', series: 'parts', title: 'Redmi Note 12 Pro 5000mAh OEM Battery', sub: 'Redmi Note 12 Pro 5G · Battery · BP4K · 67W Rated · >90% Health', grade: 'OEM', price: 1450, orig: 2100, icon: 'fa-solid fa-car-battery' },
  { id: 362, type: 'parts', brand: 'xiaomi', series: 'parts', title: 'Redmi Note 12 Pro Motherboard (8/128GB)', sub: 'Redmi Note 12 Pro 5G · Logic Board · Dimensity 1080 · Unlocked', grade: 'OEM', price: 3950, orig: 5800, icon: 'fa-solid fa-microchip' },
  { id: 363, type: 'parts', brand: 'xiaomi', series: 'parts', title: 'Redmi Note 11 6.43" 90Hz AMOLED', sub: 'Redmi Note 11 · Display · FHD+ · Original Service Pull', grade: 'OEM', price: 2650, orig: 3900, icon: 'fa-solid fa-desktop' },
  { id: 364, type: 'parts', brand: 'xiaomi', series: 'parts', title: 'Redmi Note 8 48MP Quad Camera Set', sub: 'Xiaomi Redmi Note 8 · Camera · Main + UW + Macro + Depth', grade: 'OEM', price: 1350, orig: 1950, icon: 'fa-solid fa-camera' },
  { id: 365, type: 'parts', brand: 'oppo', series: 'parts', title: 'Oppo Reno 12 Pro Quad-Curved AMOLED', sub: 'Oppo Reno 12 Pro 5G · Display · 6.7" 120Hz · Original Pull', grade: 'OEM', price: 5600, orig: 8200, icon: 'fa-solid fa-desktop' },
  { id: 366, type: 'parts', brand: 'oppo', series: 'parts', title: 'Oppo Reno 12 Pro 50MP Portrait Camera', sub: 'Oppo Reno 12 Pro 5G · Camera · 2x Telephoto + OIS Main', grade: 'OEM', price: 3450, orig: 5100, icon: 'fa-solid fa-camera' },
  { id: 367, type: 'parts', brand: 'oppo', series: 'parts', title: 'Oppo Reno 12 Pro Logic Board (12/256GB)', sub: 'Oppo Reno 12 Pro 5G · Logic Board · Dimensity 7300-Energy · Clean', grade: 'OEM', price: 6400, orig: 9400, icon: 'fa-solid fa-microchip' },
  { id: 368, type: 'parts', brand: 'oppo', series: 'parts', title: 'Oppo Reno 11 6.7" 120Hz 3D Curved OLED', sub: 'Oppo Reno 11 5G · Display · FHD+ HDR10+ · Original Pull', grade: 'OEM', price: 4600, orig: 6800, icon: 'fa-solid fa-desktop' },
  { id: 369, type: 'parts', brand: 'oppo', series: 'parts', title: 'Oppo Reno 11 4800mAh Original Battery', sub: 'Oppo Reno 11 5G · Battery · BLPA25 · 67W SuperVOOC · >91%', grade: 'OEM', price: 1650, orig: 2450, icon: 'fa-solid fa-car-battery' },
  { id: 370, type: 'parts', brand: 'oppo', series: 'parts', title: 'Oppo F25 Pro 64MP Triple Rear Camera', sub: 'Oppo F25 Pro 5G · Camera · OV64B Main + 8MP UW + 2MP Macro', grade: 'OEM', price: 2500, orig: 3700, icon: 'fa-solid fa-camera' },
  { id: 371, type: 'parts', brand: 'oppo', series: 'parts', title: 'Oppo F25 Pro 6.7" Borderless AMOLED', sub: 'Oppo F25 Pro 5G · Display · 120Hz · Original Service Pull', grade: 'OEM', price: 3800, orig: 5600, icon: 'fa-solid fa-desktop' },
  { id: 372, type: 'parts', brand: 'oppo', series: 'parts', title: 'Oppo A78 5G USB-C Charging Sub-Board', sub: 'Oppo A78 5G · Charging / Flex · 33W SuperVOOC + Mic · OEM', grade: 'OEM', price: 800, orig: 1150, icon: 'fa-solid fa-plug' },
  { id: 373, type: 'parts', brand: 'oppo', series: 'parts', title: 'Oppo A78 5G 5000mAh Li-Po Battery', sub: 'Oppo A78 5G · Battery · BLP877 · Health >90%', grade: 'OEM', price: 1250, orig: 1850, icon: 'fa-solid fa-car-battery' },
  { id: 374, type: 'parts', brand: 'oppo', series: 'parts', title: 'Oppo A11K 6.22" IPS LCD Display Combo', sub: 'Oppo A11K · Display · HD+ · Tested Original Pull', grade: 'OEM', price: 1450, orig: 2100, icon: 'fa-solid fa-desktop' },
  { id: 375, type: 'parts', brand: 'oppo', series: 'parts', title: 'Oppo A11K 13MP Dual Rear Camera', sub: 'Oppo A11K · Camera · Main + Depth Sensor · OEM', grade: 'OEM', price: 750, orig: 1100, icon: 'fa-solid fa-camera' },
  { id: 376, type: 'parts', brand: 'vivo', series: 'parts', title: 'Vivo X100 ZEISS 50MP Triple Camera', sub: 'Vivo X100 5G · Camera · IMX920 OIS + 64MP 3x Periscope', grade: 'OEM', price: 8000, orig: 11800, icon: 'fa-solid fa-camera' },
  { id: 377, type: 'parts', brand: 'vivo', series: 'parts', title: 'Vivo X100 6.78" 8T LTPO AMOLED Panel', sub: 'Vivo X100 5G · Display · 120Hz 3000-nit · Original Pull', grade: 'OEM', price: 9000, orig: 13200, icon: 'fa-solid fa-desktop' },
  { id: 378, type: 'parts', brand: 'vivo', series: 'parts', title: 'iQOO 12 Snapdragon 8 Gen 3 Motherboard', sub: 'iQOO 12 5G · Logic Board · 12GB/256GB + Q1 Gaming Chip', grade: 'OEM', price: 10750, orig: 15800, icon: 'fa-solid fa-microchip' },
  { id: 379, type: 'parts', brand: 'vivo', series: 'parts', title: 'iQOO 12 6.78" 144Hz LTPO AMOLED', sub: 'iQOO 12 5G · Display · 1.5K Flat Panel · Original Pull', grade: 'OEM', price: 8100, orig: 11900, icon: 'fa-solid fa-desktop' },
  { id: 380, type: 'parts', brand: 'vivo', series: 'parts', title: 'iQOO 12 5000mAh Dual-Cell Battery', sub: 'iQOO 12 5G · Battery · 120W FlashCharge · >92% Health', grade: 'OEM', price: 2100, orig: 3100, icon: 'fa-solid fa-car-battery' },
  { id: 381, type: 'parts', brand: 'vivo', series: 'parts', title: 'Vivo V30 Pro ZEISS 50MP Camera Array', sub: 'Vivo V30 Pro 5G · Camera · IMX920 + 50MP Portrait + Aura Light', grade: 'OEM', price: 5050, orig: 7400, icon: 'fa-solid fa-camera' },
  { id: 382, type: 'parts', brand: 'vivo', series: 'parts', title: 'Vivo V30 Pro 1.5K 120Hz Curved AMOLED', sub: 'Vivo V30 Pro 5G · Display · 6.78" · Original Service Pull', grade: 'OEM', price: 5350, orig: 7900, icon: 'fa-solid fa-desktop' },
  { id: 383, type: 'parts', brand: 'vivo', series: 'parts', title: 'iQOO Neo 7 Pro 50MP GN5 OIS Camera', sub: 'iQOO Neo 7 Pro 5G · Camera · Main + 8MP UW + 2MP Macro', grade: 'OEM', price: 3050, orig: 4500, icon: 'fa-solid fa-camera' },
  { id: 384, type: 'parts', brand: 'vivo', series: 'parts', title: 'iQOO Neo 7 Pro USB-C Charging Flex', sub: 'iQOO Neo 7 Pro 5G · Charging / Flex · 120W Dual-IC Sub-Board · OEM', grade: 'OEM', price: 1050, orig: 1550, icon: 'fa-solid fa-plug' },
  { id: 385, type: 'parts', brand: 'vivo', series: 'parts', title: 'Vivo T2x 5G 6.58" FHD+ LCD Display', sub: 'Vivo T2x 5G · Display · Original Pull · Zero Dead Pixels', grade: 'OEM', price: 1950, orig: 2900, icon: 'fa-solid fa-desktop' },
  { id: 386, type: 'parts', brand: 'vivo', series: 'parts', title: 'Vivo Y16 5000mAh Li-Ion Battery', sub: 'Vivo Y16 · Battery · B-W3 · Health >90% Tested', grade: 'OEM', price: 1100, orig: 1650, icon: 'fa-solid fa-car-battery' },
  { id: 387, type: 'parts', brand: 'motorola', series: 'parts', title: 'Edge 50 Pro 1.5K 144Hz pOLED Display', sub: 'Motorola Edge 50 Pro 5G · Display · 6.7" Pantone Validated · Original', grade: 'OEM', price: 5300, orig: 7800, icon: 'fa-solid fa-desktop' },
  { id: 388, type: 'parts', brand: 'motorola', series: 'parts', title: 'Edge 50 Pro 50MP OIS + 3x Telephoto', sub: 'Motorola Edge 50 Pro 5G · Camera · f/1.4 Aperture · Tested Pull', grade: 'OEM', price: 3550, orig: 5200, icon: 'fa-solid fa-camera' },
  { id: 389, type: 'parts', brand: 'motorola', series: 'parts', title: 'Edge 50 Pro Motherboard (12GB/256GB)', sub: 'Motorola Edge 50 Pro 5G · Logic Board · Snapdragon 7 Gen 3 · Unlocked', grade: 'OEM', price: 5850, orig: 8600, icon: 'fa-solid fa-microchip' },
  { id: 390, type: 'parts', brand: 'motorola', series: 'parts', title: 'Edge 40 Neo 6.55" 144Hz Curved pOLED', sub: 'Motorola Edge 40 Neo · Display · FHD+ · Original Service Pull', grade: 'OEM', price: 3800, orig: 5600, icon: 'fa-solid fa-desktop' },
  { id: 391, type: 'parts', brand: 'motorola', series: 'parts', title: 'Edge 40 Neo 5000mAh 68W Battery', sub: 'Motorola Edge 40 Neo · Battery · QM50 · Health >91% Tested', grade: 'OEM', price: 1500, orig: 2200, icon: 'fa-solid fa-car-battery' },
  { id: 392, type: 'parts', brand: 'motorola', series: 'parts', title: 'Moto G84 5G 6.5" 120Hz pOLED Screen', sub: 'Moto G84 5G · Display · 10-bit FHD+ · Original Pull', grade: 'OEM', price: 3000, orig: 4400, icon: 'fa-solid fa-desktop' },
  { id: 393, type: 'parts', brand: 'motorola', series: 'parts', title: 'Moto G84 5G 50MP OIS Dual Camera', sub: 'Moto G84 5G · Camera · Main + 8MP Ultra-Wide/Macro', grade: 'OEM', price: 1850, orig: 2700, icon: 'fa-solid fa-camera' },
  { id: 394, type: 'parts', brand: 'motorola', series: 'parts', title: 'Moto G54 5G 6000mAh High-Cap Battery', sub: 'Moto G54 5G · Battery · PC60 · Health >92% Tested', grade: 'OEM', price: 1450, orig: 2150, icon: 'fa-solid fa-car-battery' },
  { id: 395, type: 'parts', brand: 'motorola', series: 'parts', title: 'Moto G54 5G USB-C Charging Port PCB', sub: 'Moto G54 5G · Charging / Flex · 33W TurboPower Sub-Board · OEM', grade: 'OEM', price: 750, orig: 1100, icon: 'fa-solid fa-plug' },
  { id: 396, type: 'parts', brand: 'motorola', series: 'parts', title: 'Moto G32 6.5" 90Hz IPS LCD Assembly', sub: 'Moto G32 · Display · FHD+ · Tested Original Pull', grade: 'OEM', price: 1750, orig: 2550, icon: 'fa-solid fa-desktop' },
  { id: 105, type: 'parts', brand: 'apple', series: 'parts', title: 'MacBook Pro Liquid Retina XDR Panel', sub: '14.2" 120Hz ProMotion · Display · Tested', grade: 'OEM', price: 18500, orig: 28000, icon: 'fa-solid fa-display' },
  { id: 106, type: 'parts', brand: 'dell', series: 'parts', title: 'Dell XPS 86Wh 6-Cell Battery Pack', sub: 'Tested >92% Capacity · Battery · OEM', grade: 'OEM', price: 4200, orig: 7500, icon: 'fa-solid fa-battery-three-quarters' }
];


/* ── 4. Navigation, modals & toast ─────────────────────────────────────── */

function nav(p) {
  const prevPage = S.page;
  S.page = p;

  // Requirement: Reset the Exploded hardware stage 3D models to default whenever entering or exiting sell & disassemble page
  if (p === 'quote' || prevPage === 'quote') {
    resetSellAndDisassembleToDefault();
    if (typeof resetTabletToDefault === 'function') resetTabletToDefault();
  }
  if (p === 'repair') {
    setTimeout(() => {
      if (typeof setRepairDevice === 'function') {
        const brandEl = document.getElementById('rep-brand');
        if (brandEl && brandEl.options.length <= 1) setRepairDevice(RepairState.device || 'phone');
        else if (typeof renderRepairServices === 'function') renderRepairServices();
      }
      if (typeof initRepairStage3D === 'function') initRepairStage3D();
      if (typeof prefillRepairDelivery === 'function') prefillRepairDelivery();
      if (typeof renderScheduledPickups === 'function') renderScheduledPickups();
    }, 60);
  }

  document.querySelectorAll('.view').forEach(v => v.classList.remove('on'));
  const target = document.getElementById('view-' + p);
  if (target) setTimeout(() => target.classList.add('on'), 10);

  /* The ribbon only draws while the page is scrolling now, and a view switch
     changes which canopies exist and where they sit. The scrollTo below
     usually wakes it as a side effect, but not when the page is already at
     the top — so ask directly, once the new view has been laid out. */
  setTimeout(() => { if (window.glyphRepaint) window.glyphRepaint(); }, 60);

  const highlight = (p === 'pdp') ? 'shop' : p;
  document.querySelectorAll('.nav-link, .mob-nav').forEach(b => {
    b.classList.toggle('active', b.dataset.p === highlight);
  });
  window.scrollTo({ top: 0, behavior: 'smooth' });

  const rail = document.getElementById('sec-rail');
  if (rail) rail.classList.toggle('on', p === 'home');

  if (p === 'shop') renderShop('dev', 'all');
  if (p === 'quote') { setTimeout(updateModels, 50); setTimeout(function() { if (typeof renderLaptopGradeCards === 'function') renderLaptopGradeCards(); }, 80); }
  if (p === 'profile') renderDatabaseUI();
  if (window.watchAnimatedDecor) setTimeout(window.watchAnimatedDecor, 60);
}

function openModal(id) { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }

function toast(msg) {
  const t = document.getElementById('toast');
  document.getElementById('toast-msg').textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 3500);
}

function setHeroSample(type) {
  const card = document.getElementById('hero-sample-card');
  const btnPhone = document.getElementById('hero-sample-phone-btn');
  const btnLaptop = document.getElementById('hero-sample-laptop-btn');
  if (!card) return;
  if (type === 'laptop') {
    card.innerHTML = `
      <div class="flex items-start justify-between gap-4 mb-3">
        <div>
          <p class="text-[10px] font-black uppercase tracking-[.16em] text-khaki-300">Sample Laptop Payout</p>
          <p class="text-xs text-slate-300 mt-0.5">Dell XPS 15 (RTX 4070) · 32GB/1TB · Good</p>
        </div>
        <i class="fa-solid fa-laptop text-2xl text-khaki-300/80"></i>
      </div>
      <p class="text-4xl sm:text-5xl font-black text-white leading-none tracking-tight">₹48,600</p>
      <p class="text-[11px] text-slate-400 mt-1.5 mb-4">Sum of six independently priced modules</p>
      <div class="space-y-2">
        <div class="val-row"><span class="text-xs font-bold text-slate-200"><i class="fa-solid fa-microchip text-indigo-300 mr-2"></i>Motherboard &amp; GPU</span><span class="text-xs font-black text-white">₹17,010</span></div>
        <div class="val-row"><span class="text-xs font-bold text-slate-200"><i class="fa-solid fa-display text-sky-300 mr-2"></i>OLED 3.5K Display</span><span class="text-xs font-black text-white">₹10,692</span></div>
        <div class="val-row"><span class="text-xs font-bold text-slate-200"><i class="fa-solid fa-hard-drive text-amber-300 mr-2"></i>1TB NVMe SSD</span><span class="text-xs font-black text-white">₹6,318</span></div>
        <div class="val-row"><span class="text-xs font-bold text-slate-200"><i class="fa-solid fa-battery-three-quarters text-emerald-300 mr-2"></i>86Wh Battery Pack</span><span class="text-xs font-black text-white">₹5,832</span></div>
      </div>
      <p class="text-[10px] text-slate-400 mt-3.5 text-center">+ 32GB RAM &amp; CNC chassis · 14-day price lock</p>
    `;
    if (btnPhone) btnPhone.className = 'px-3 py-1 rounded-lg text-xs font-bold text-slate-300 hover:text-white transition-all';
    if (btnLaptop) btnLaptop.className = 'px-3 py-1 rounded-lg text-xs font-bold bg-[#A85B28] text-white shadow-sm transition-all';
  } else {
    card.innerHTML = `
      <div class="flex items-start justify-between gap-4 mb-3">
        <div>
          <p class="text-[10px] font-black uppercase tracking-[.16em] text-khaki-300">Sample Phone Payout</p>
          <p class="text-xs text-slate-300 mt-0.5">iPhone 14 Pro · 256GB · Good</p>
        </div>
        <i class="fa-solid fa-mobile-screen-button text-2xl text-khaki-300/80"></i>
      </div>
      <p class="text-4xl sm:text-5xl font-black text-white leading-none tracking-tight">₹29,100</p>
      <p class="text-[11px] text-slate-400 mt-1.5 mb-4">Sum of five independently priced parts</p>
      <div class="space-y-2">
        <div class="val-row"><span class="text-xs font-bold text-slate-200"><i class="fa-solid fa-display text-sky-300 mr-2"></i>Display</span><span class="text-xs font-black text-white">₹9,400</span></div>
        <div class="val-row"><span class="text-xs font-bold text-slate-200"><i class="fa-solid fa-camera text-amber-300 mr-2"></i>Camera</span><span class="text-xs font-black text-white">₹5,200</span></div>
        <div class="val-row"><span class="text-xs font-bold text-slate-200"><i class="fa-solid fa-battery-three-quarters text-rose-300 mr-2"></i>Battery</span><span class="text-xs font-black text-white">₹2,300</span></div>
      </div>
      <p class="text-[10px] text-slate-400 mt-3.5 text-center">+ logic board &amp; housing · 14-day price lock</p>
    `;
    if (btnPhone) btnPhone.className = 'px-3 py-1 rounded-lg text-xs font-bold bg-[#A85B28] text-white shadow-sm transition-all';
    if (btnLaptop) btnLaptop.className = 'px-3 py-1 rounded-lg text-xs font-bold text-slate-300 hover:text-white transition-all';
  }
}

function setHomeBreakdownDevice(type) {
  const phoneView = document.getElementById('breakdown-phone-view');
  const laptopView = document.getElementById('breakdown-laptop-view');
  const btnPhone = document.getElementById('btn-breakdown-phone');
  const btnLaptop = document.getElementById('btn-breakdown-laptop');
  if (type === 'laptop') {
    if (phoneView) phoneView.classList.add('hidden');
    if (laptopView) laptopView.classList.remove('hidden');
    if (btnPhone) btnPhone.classList.remove('active');
    if (btnLaptop) btnLaptop.classList.add('active');
  } else {
    if (laptopView) laptopView.classList.add('hidden');
    if (phoneView) phoneView.classList.remove('hidden');
    if (btnLaptop) btnLaptop.classList.remove('active');
    if (btnPhone) btnPhone.classList.add('active');
  }
  const secWorth = document.getElementById('sec-worth');
  if (secWorth && !prefersReducedMotion()) {
    secWorth.classList.remove('in-view');
    requestAnimationFrame(() => requestAnimationFrame(() => secWorth.classList.add('in-view')));
  }
}

// ─── ACCOUNT DATABASE UI ───


/* ── 5. Profile & database-backed UI ───────────────────────────────────── */

function renderDatabaseUI() {
  const user = window.DB.get('user', { name: 'Guest User', email: 'guest@resell.com', city: 'Bhatpara, WB', photoURL: '', isLoggedIn: false });
  const quotes = window.DB.get('quotes', []);
  const orders = window.DB.get('orders', []);
  const addrs = window.DB.get('addresses', []);

  document.getElementById('prof-name').textContent = user.name;
  document.getElementById('prof-email').textContent = user.isLoggedIn 
    ? `${user.email} · Connected to Firebase Project resell-123`
    : 'Sign in with Google to sync active quotations, orders, and addresses.';
  
  document.getElementById('prof-status-badge').textContent = user.isLoggedIn ? 'Firebase Verified Member' : 'Guest Account';
  document.getElementById('auth-label').textContent = user.isLoggedIn ? user.name.split(' ')[0] : 'Sign in with Google';
  
  if (user.isLoggedIn) {
    document.getElementById('prof-signout-btn').classList.remove('hidden');
  } else {
    document.getElementById('prof-signout-btn').classList.add('hidden');
  }

  // Active Quotes
  document.getElementById('active-q-count').textContent = quotes.length + ' Active';
  const totalQuoteVal = quotes.reduce((a, b) => a + b.price, 0);
  document.getElementById('seller-quotes-total-txt').textContent = 'Total ₹' + totalQuoteVal.toLocaleString('en-IN');

  const qList = document.getElementById('seller-quotes-list');
  if (quotes.length === 0) {
    qList.innerHTML = '<div class="p-6 text-center bg-slate-50 rounded-2xl border border-slate-200 text-slate-400 text-xs font-semibold">No active quotations yet. Value a smartphone or laptop to lock in your price.</div>';
    document.getElementById('home-saved-quote-title').textContent = 'No Active Quote';
    document.getElementById('home-saved-quote-price').textContent = 'Value a phone or laptop to lock price';
  } else {
    qList.innerHTML = quotes.map(q => `
      <div id="quote-card-${q.id}" class="p-4 rounded-2xl border border-slate-200 bg-slate-50/50 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div class="flex items-center gap-3">
          <div class="w-11 h-11 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-xl text-[#284139] flex-shrink-0">
            <i class="fa-solid fa-mobile"></i>
          </div>
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-bold text-sm text-slate-900">${q.title}</span>
              <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">${q.status}</span>
            </div>
            <p class="text-xs text-slate-500">Condition: ${q.condition} · Hub: ${q.hub}</p>
          </div>
        </div>
        <div class="flex items-center gap-3 w-full md:w-auto justify-between md:justify-end">
          <div class="text-right">
            <p class="text-xs text-slate-400">Offer Amount</p>
            <p class="text-xl font-black text-[#284139]">₹${q.price.toLocaleString('en-IN')}</p>
          </div>
          <div class="flex gap-2">
            <button onclick="openModal('pickup-modal')" class="px-3.5 py-2.5 rounded-xl bg-[#A85B28] hover:bg-[#8A4A20] text-white font-bold text-xs">Schedule Pickup</button>
            <button onclick="removeQuoteFromDB('${q.id}')" class="px-2.5 py-2.5 rounded-xl border border-rose-200 text-rose-600 hover:bg-rose-50 font-bold text-xs"><i class="fa-solid fa-trash"></i></button>
          </div>
        </div>
      </div>
    `).join('');
    
    document.getElementById('home-saved-quote-title').textContent = quotes[0].title;
    document.getElementById('home-saved-quote-price').textContent = `₹${quotes[0].price.toLocaleString('en-IN')} Locked`;
  }

  // Active Orders
  document.getElementById('orders-count').textContent = orders.length + ' Active';
  const oList = document.getElementById('buyer-orders-list');
  if (orders.length === 0) {
    oList.innerHTML = '<div class="p-6 text-center bg-slate-50 rounded-2xl border border-slate-200 text-slate-400 text-xs font-semibold">No purchased devices found. Visit the storefront to explore certified devices.</div>';
    document.getElementById('last-order-txt').textContent = 'No Orders Yet';
  } else {
    oList.innerHTML = orders.map(o => `
      <div id="order-card-${o.id}" class="p-4 rounded-2xl border border-slate-200 bg-slate-50/50 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div class="flex items-center gap-3">
          <div class="w-11 h-11 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-xl text-[#A85B28] flex-shrink-0">
            <i class="fa-solid fa-shield-heart"></i>
          </div>
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-bold text-sm text-slate-900">${o.title}</span>
              <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">1-Yr Warranty Active</span>
            </div>
            <p class="text-xs text-slate-500">Order #${o.id} · Certified by PaciFIQ</p>
            <p class="text-xs text-[#A85B28] font-semibold">${o.warrantyDays} Days Remaining on Guarantee</p>
          </div>
        </div>
        <div class="flex items-center gap-2 w-full md:w-auto justify-between md:justify-end">
          <button onclick="openModal('track-modal')" class="px-3.5 py-2.5 rounded-xl bg-[#284139] text-white font-bold text-xs">Track</button>
          <button onclick="removeOrderFromDB('${o.id}')" class="px-2.5 py-2.5 rounded-xl border border-rose-200 text-rose-600 hover:bg-rose-50 font-bold text-xs"><i class="fa-solid fa-trash"></i></button>
        </div>
      </div>
    `).join('');
    document.getElementById('last-order-txt').textContent = orders[0].title;
  }

  // Addresses
  const aList = document.getElementById('address-list');
  if (addrs.length === 0) {
    aList.innerHTML = '<div class="p-4 text-center bg-slate-50 rounded-xl border border-slate-200 text-slate-400 text-xs font-semibold">No saved addresses. Click "+ Add Address" to create one.</div>';
  } else {
    aList.innerHTML = addrs.map(a => `
      <div class="p-3 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between text-xs">
        <div><p class="font-bold text-slate-900">${a.label}</p><p class="text-slate-500">${a.text}</p></div>
        <div class="flex gap-2">
          <button onclick="removeAddressFromDB('${a.id}')" class="text-rose-500 hover:underline font-bold">Remove</button>
        </div>
      </div>
    `).join('');
  }
}

function removeQuoteFromDB(id) {
  let quotes = window.DB.get('quotes', []);
  quotes = quotes.filter(q => q.id !== id);
  window.DB.set('quotes', quotes);
  renderDatabaseUI();
  toast('Quote removed from database');
}

function removeOrderFromDB(id) {
  let orders = window.DB.get('orders', []);
  orders = orders.filter(o => o.id !== id);
  window.DB.set('orders', orders);
  renderDatabaseUI();
  toast('Order record removed from database');
}

function removeAddressFromDB(id) {
  let addrs = window.DB.get('addresses', []);
  addrs = addrs.filter(a => a.id !== id);
  window.DB.set('addresses', addrs);
  renderDatabaseUI();
  toast('Address removed from database');
}

function addNewAddressPrompt() {
  const txt = prompt('Enter your full delivery/pickup address:');
  if (!txt) return;
  const addrs = window.DB.get('addresses', []);
  addrs.push({ id: 'addr-' + Date.now(), label: 'Saved Address', text: txt });
  window.DB.set('addresses', addrs);
  renderDatabaseUI();
  toast('Address saved to database!');
}


/* ── 6. Sell flow: mode, models, valuation & disassembly ───────────────── */

function setMode(m) {
  S.mode = m;
  document.getElementById('mode-seller').classList.toggle('active', m === 'seller');
  document.getElementById('mode-buyer').classList.toggle('active', m === 'buyer');
  document.getElementById('seller-view').classList.toggle('hidden', m !== 'seller');
  document.getElementById('buyer-view').classList.toggle('hidden', m !== 'buyer');
}

function updateModels() {
  const brand = document.getElementById('sel-brand').value;
  const sel = document.getElementById('sel-model');
  sel.innerHTML = '<option value="" disabled selected>(Choose Model)</option>';
  if (brand && BRANDS[brand]) {
    BRANDS[brand].forEach(m => {
      const o = document.createElement('option');
      o.value = m;
      o.textContent = m;
      sel.appendChild(o);
    });
  }
}

/* ── 6a. Component grading ───────────────────────────────────────────────
   One group per BOM part, so a grade the seller can actually observe maps
   straight onto the line item it discounts. `mult` scales that part's aged
   value; `weight` is the part's share of the 0-100 condition score shown in
   the live panel (weights sum to 1). Options run best → worst and the first
   is the default, which is what makes an untouched form read as mint.
   Rendered by renderGradeCards(), priced by computeQuote(). */
const GRADE_GROUPS = [
  {
    key: 'display', part: 'display', weight: 0.30,
    icon: 'fa-mobile-screen', title: 'Display', sub: 'How does the screen look?',
    options: [
      { v: 'flawless', label: 'Flawless',        desc: 'No marks at any angle',           mult: 1.00, tag: '100% tested' },
      { v: 'light',    label: 'Light scratches', desc: 'Visible off, invisible in use',   mult: 0.88, tag: 'Light scratches' },
      { v: 'deep',     label: 'Deep scratches',  desc: 'Catch a fingernail',              mult: 0.68, tag: 'Deep scratches' },
      { v: 'cracked',  label: 'Cracked',         desc: 'Glass broken or lifting',         mult: 0.35, tag: 'Digitizer cracked' },
      { v: 'burn',     label: 'Dead / burn-in',  desc: 'Dead pixels, lines or ghosting',  mult: 0.15, tag: 'Panel faulty' }
    ]
  },
  {
    key: 'frame', part: 'chassis', weight: 0.15,
    icon: 'fa-layer-group', title: 'Frame &amp; back', sub: 'What about the housing?',
    options: [
      { v: 'mint',    label: 'Mint',         desc: 'Looks unused',               mult: 1.00 },
      { v: 'scuffs',  label: 'Minor scuffs', desc: 'Small edge wear',            mult: 0.86 },
      { v: 'dents',   label: 'Dents',        desc: 'Noticeable bends or gouges', mult: 0.62 },
      { v: 'cracked', label: 'Cracked back', desc: 'Rear glass damaged',         mult: 0.40 }
    ]
  },
  {
    key: 'battery', part: 'battery', weight: 0.20,
    icon: 'fa-car-battery', title: 'Battery', sub: 'What is the health reading?',
    options: [
      { v: 'high',    label: '90% or above',     desc: 'Effectively as-new capacity',   mult: 1.00, tag: 'Health 90%+' },
      { v: 'mid',     label: '80 to 89%',        desc: 'Normal for age',                mult: 0.80, tag: 'Health 80-89%' },
      { v: 'low',     label: 'Below 80%',        desc: 'Noticeably shorter runtime',    mult: 0.52, tag: 'Health under 80%' },
      { v: 'service', label: 'Service required', desc: 'Swelling or sudden shutdowns',  mult: 0.20, tag: 'Service required' }
    ]
  },
  {
    key: 'camera', part: 'camera', weight: 0.15,
    icon: 'fa-camera', title: 'Cameras', sub: 'Do all the lenses shoot cleanly?',
    options: [
      { v: 'clean',   label: 'All clean',       desc: 'Sharp on every lens',      mult: 1.00 },
      { v: 'dust',    label: 'Dust or specks',  desc: 'Visible in bright shots',  mult: 0.82 },
      { v: 'onefail', label: 'One lens faulty', desc: 'Blurry, shaky or dead',    mult: 0.55 },
      { v: 'broken',  label: 'Glass cracked',   desc: 'Rear camera glass broken', mult: 0.30 }
    ]
  },
  {
    key: 'logic', part: 'logic', weight: 0.20,
    icon: 'fa-microchip', title: 'Board &amp; sensors', sub: 'How does it behave once it is on?',
    options: [
      { v: 'ok',       label: 'Boots normally',      desc: 'Every sensor responds',     mult: 1.00 },
      { v: 'minor',    label: 'Minor faults',        desc: 'Face unlock or mic issues', mult: 0.78 },
      { v: 'unstable', label: 'Restarts or freezes', desc: 'Unstable under load',       mult: 0.50 },
      { v: 'dead',     label: 'Will not power on',   desc: 'No boot, no charge',        mult: 0.18 }
    ]
  }
];

/* Score bands. `cond` folds the 0-100 score back onto the four coarse
   conditions the quote records and the teardown copy already speak. */
const GRADE_BANDS = [
  { min: 97, label: 'Mint',      cond: 'flawless', ring: '#F8D794' },
  { min: 85, label: 'Excellent', cond: 'flawless', ring: '#CFB98C' },
  { min: 70, label: 'Good',      cond: 'good',     ring: '#809076' },
  { min: 50, label: 'Fair',      cond: 'cracked',  ring: '#E5A876' },
  { min: 0,  label: 'Salvage',   cond: 'dead',     ring: '#D2874C' }
];

const defaultGrades = () =>
  GRADE_GROUPS.reduce((acc, g) => { acc[g.key] = g.options[0].v; return acc; }, {});

const gradeOption = (g) => g.options.find(o => o.v === S.grades[g.key]) || g.options[0];

function renderGradeCards() {
  const host = document.getElementById('grade-cards');
  if (!host) return;
  host.innerHTML = GRADE_GROUPS.map((g, gi) => `
    <div class="bg-white p-5 rounded-3xl border border-slate-100 shadow-sm">
      <div class="flex items-start gap-3 mb-4">
        <span class="w-9 h-9 rounded-xl bg-emerald-50 border border-khaki-200 flex items-center justify-center text-[#284139] shrink-0">
          <i class="fa-solid ${g.icon} text-sm"></i>
        </span>
        <div class="min-w-0">
          <h4 class="font-bold text-sm text-slate-900">${g.title}</h4>
          <p class="text-xs text-slate-400">${g.sub}</p>
        </div>
        <span class="ml-auto text-[10px] font-bold uppercase tracking-wider text-slate-400 whitespace-nowrap">${gi + 1} / ${GRADE_GROUPS.length}</span>
      </div>
      <!-- Two-up while the cards have the page width; one-up from lg, where
           they sit in the narrow right column beside the teardown. -->
      <div class="grid sm:grid-cols-2 lg:grid-cols-1 gap-2.5">
        ${g.options.map(o => `
        <button type="button" onclick="setGrade('${g.key}','${o.v}')"
                data-grade="${g.key}" data-val="${o.v}"
                aria-pressed="${S.grades[g.key] === o.v}"
                class="grade-tile${S.grades[g.key] === o.v ? ' on' : ''}">
          <span class="grade-tile-txt">
            <span class="grade-tile-label">${o.label}</span>
            <span class="grade-tile-desc">${o.desc}</span>
          </span>
          <span class="grade-dot"></span>
        </button>`).join('')}
      </div>
    </div>`).join('');
}

function setGrade(key, value) {
  S.grades[key] = value;
  document.querySelectorAll(`[data-grade="${key}"]`).forEach(el => {
    const on = el.dataset.val === value;
    el.classList.toggle('on', on);
    el.setAttribute('aria-pressed', String(on));
  });
  refreshGradeEstimate();
}

function resetGrades() {
  S.grades = defaultGrades();
  renderGradeCards();
  refreshGradeEstimate();
  toast('Grades reset to mint.');
}

/* Single source of truth for the Sell tab's numbers: the live panel, the
   teardown burst, the exploded grid and the BOM ledger all read this. */
function computeQuote() {
  const val = (id, fallback) => {
    const el = document.getElementById(id);
    return (el && el.value) ? el.value : fallback;
  };
  const brand    = val('sel-brand', 'realme');
  const model    = val('sel-model', 'Realme Narzo 60 (128GB)');
  const buyYear  = parseInt(val('sel-buy-year', '2023'), 10);
  const buyMonth = parseInt(val('sel-buy-month', '8'), 10);

  const nowYear = 2026, nowMonth = 8;
  const ageMonths = Math.max(1, (nowYear - buyYear) * 12 + (nowMonth - buyMonth));

  // 1. Base Market Value from Tiered Dictionary
  const baseMarketValue = MODEL_MSRP[model] || (brand === 'apple' ? 85000 : (brand === 'realme' ? 12000 : 35000));

  // 2. Age Depreciation Factor based on tiered retention and decay
  const { decay, retention } = getTierDecayParams(baseMarketValue);
  const ageDepreciationFactor = Math.max(0.10, Math.round(Math.pow(1 - decay, ageMonths) * retention * 10000) / 10000);

  // 3. Condition Multiplier from component grade score
  const tags = {}, deducts = [];
  let conditionMultiplier = 0;

  GRADE_GROUPS.forEach(g => {
    const opt = gradeOption(g);
    tags[g.key] = opt.tag || opt.label;
    conditionMultiplier += g.weight * opt.mult;
  });

  const pct  = Math.round(conditionMultiplier * 100);
  const band = GRADE_BANDS.find(b => pct >= b.min) || GRADE_BANDS[GRADE_BANDS.length - 1];

  // FORMULA: Final Payout = Base Market Value × Age Depreciation Factor × Condition Multiplier
  const finalPayout = Math.round(baseMarketValue * ageDepreciationFactor * conditionMultiplier);
  const mintPayout  = Math.round(baseMarketValue * ageDepreciationFactor * 1.00);

  // 4. Component-Level Decomposition (Display, Logic, Camera, Battery, Chassis sum up to 100% of Final Payout)
  const vals = {}, mintVals = {};
  GRADE_GROUPS.forEach(g => {
    const weight = COMPONENT_WEIGHTS[g.part] || 0.20;
    const mintV = Math.round(mintPayout * weight);
    const v = Math.round(finalPayout * weight);
    mintVals[g.part] = mintV;
    vals[g.part]     = v;
    if (mintV > v) deducts.push({ title: g.title, label: gradeOption(g).label, amount: mintV - v });
  });

  // Ensure exact penny mathematical equality so sum(vals) === finalPayout
  const currentSum = Object.values(vals).reduce((a, b) => a + b, 0);
  if (vals.logic) vals.logic += (finalPayout - currentSum);

  const mintSum = Object.values(mintVals).reduce((a, b) => a + b, 0);
  if (mintVals.logic) mintVals.logic += (mintPayout - mintSum);

  return {
    brand, model, ageMonths, buyYear, vals, mintVals, tags, deducts, band, pct,
    baseMarketValue, ageDepreciationFactor, conditionMultiplier,
    gross:     finalPayout,
    net:       finalPayout,
    mintGross: mintPayout,
    mintNet:   mintPayout,
    mult:      conditionMultiplier
  };
}

/* The five priced parts, in the order they are drawn down the diagram:
   [SVG label id, BOM key, ledger title, ledger icon]. */
const EXPLODE_PARTS = [
  ['ex-display', 'display', 'Display Panel',   'fa-mobile-screen'],
  ['ex-logic',   'logic',   'Logic Board',     'fa-microchip'],
  ['ex-battery', 'battery', 'Battery Cell',    'fa-car-battery'],
  ['ex-camera',  'camera',  'Camera Module',   'fa-camera'],
  ['ex-chassis', 'chassis', 'Chassis & Frame', 'fa-crop-simple']
];

/* Repaints the pricing window under the diagram — headline payout, grade ring,
   BOM ledger and deductions — and, once the phone is apart, the figures beside
   the parts themselves. Returns the quote so callers that need the numbers
   (runDisassembly) do not compute them twice. */
function refreshGradeEstimate() {
  const q = computeQuote();
  const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  const rupees = (n) => '₹' + n.toLocaleString('en-IN');

  set('grade-value', rupees(q.net));
  set('grade-value-sub', `${q.model} · after 18% platform fee`);
  set('grade-age-chip', `${q.ageMonths} months old`);
  set('grade-score', q.pct);
  set('grade-band', q.band.label);
  set('grade-mint', rupees(q.mintNet));

  const ring = document.getElementById('grade-ring');
  if (ring) {
    const c = 2 * Math.PI * 26;
    ring.style.strokeDasharray = `${(q.pct / 100 * c).toFixed(1)} ${c.toFixed(1)}`;
    ring.style.stroke = q.band.ring;
  }
  const bandEl = document.getElementById('grade-band');
  if (bandEl) bandEl.style.color = q.band.ring;

  // BOM ledger: one row per part, sharing the diagram's order.
  const rows = document.getElementById('bom-rows');
  if (rows) {
    const partGrade = GRADE_GROUPS.reduce((acc, g) => { acc[g.part] = gradeOption(g).label; return acc; }, {});
    rows.innerHTML = EXPLODE_PARTS.map(([, key, title, icon]) => {
      const v = q.vals[key];
      const pct = q.gross ? Math.round((v / q.gross) * 100) : 0;
      return `
      <div class="p-2.5 rounded-xl bg-white/5 border border-white/10">
        <div class="flex justify-between text-xs mb-1.5">
          <span class="font-bold text-white flex items-center gap-1.5"><i class="fa-solid ${icon} text-khaki-300"></i>${title}</span>
          <span class="font-black text-khaki-300">${rupees(v)}</span>
        </div>
        <div class="w-full h-1.5 bg-white/10 rounded-full overflow-hidden">
          <div class="h-full bg-khaki-300 rounded-full transition-all duration-500" style="width:${pct}%"></div>
        </div>
        <div class="flex justify-between text-[10px] text-slate-400 mt-1">
          <span>${pct}% of BOM</span>
          <span>Graded: ${partGrade[key]}</span>
        </div>
      </div>`;
    }).join('');
  }

  const list = document.getElementById('grade-deducts');
  if (list) {
    list.innerHTML = q.deducts.length
      ? q.deducts.map(d => `
        <div class="flex items-center justify-between gap-3 text-xs py-1">
          <span class="text-slate-300 truncate"><span class="font-bold text-white">${d.title}</span> · ${d.label}</span>
          <span class="font-black text-terra-300 whitespace-nowrap">−${rupees(d.amount)}</span>
        </div>`).join('')
      : '<p class="text-xs font-bold text-khaki-300 py-1">No deductions — graded as mint.</p>';
  }

  const condField = document.getElementById('sel-cond');
  if (condField) condField.value = q.band.cond;

  // Once the parts are apart their figures stay live, so re-grading after a
  // teardown updates the callouts too.
  if (isTornDown()) EXPLODE_PARTS.forEach(([, key]) => setPartValue(key, rupees(q.vals[key])));

  return q;
}


/* ── 6b. WebGL teardown ──────────────────────────────────────────────────
   A real exploded 3D view of the device: every part is built from geometry
   (rounded slabs, cylinders, tori), seated where it actually sits inside the
   phone, and separated along the phone's thickness axis when the teardown
   runs. The camera pulls back and swings round as they part, and the viewer
   can drag to orbit.

   It is strictly an upgrade over the SVG teardown, never a requirement: if
   three.js did not load, or the GPU has no WebGL, init() returns false and
   the page keeps the SVG. Everything outside this module talks to it through
   Teardown3D.ready / .explode() / .assemble() / .setValue(), all of which are
   safe to call when it never started.

   Units are centimetres — the device is 7.1 × 14.6 × 0.8, so part sizes read
   like a spec sheet rather than arbitrary scene units.
   ────────────────────────────────────────────────────────────────────────── */

const Teardown3D = (function () {
  const W = 7.1, H = 14.6;                 // device footprint
  const EXPLODE_MS = 1500;                 // separation, start to settle
  // Camera on a spherical rig: tight and near-square on the assembled device,
  // pulled back and swung round once the stack has to be read edge-on.
  // Looking down on the assembled phone as it lies on the bench, then
  // dropping towards its own level as it lifts apart — which is the angle
  // that reads the separated layers as a stack of plates.
  const SEAT = { r: 31, az: 0.22, el: 0.95 };
  const APART = { r: 40, az: 0.30, el: 0.34 };

  /* Every layer gets its own material, because a teardown where each part is
     a different substance is the whole point — cover glass, brushed midframe,
     blue FR-4, a graphite cell, sapphire lenses, copper windings and a warm
     titanium shell. The page's khaki and Egyptian Earth still run through it
     as the gilding and the coil, so it belongs to the same UI. */
  const M = {
    glass:    { color: 0x070A11, metalness: 0.62, roughness: 0.15 },  // cover glass, blue-black
    screen:   { color: 0x04060A, metalness: 0.00, roughness: 0.44, emissive: 0x0A2331, emissiveIntensity: 0.14 },
    steel:    { color: 0x8E979C, metalness: 0.95, roughness: 0.28 },  // midframe rails, taptic shell
    nickel:   { color: 0x848F96, metalness: 0.92, roughness: 0.18 },  // shield cans
    gold:     { color: 0xE3B85C, metalness: 0.98, roughness: 0.17 },  // pads, connectors, lens rings
    board:    { color: 0x18376E, metalness: 0.25, roughness: 0.58 },  // FR-4, blue
    chip:     { color: 0x0D1016, metalness: 0.42, roughness: 0.36 },  // packaged dies
    cell:     { color: 0x343A42, metalness: 0.35, roughness: 0.54 },  // graphite battery pouch
    cellTrim: { color: 0xE8C071, metalness: 0.28, roughness: 0.50 },  // printed cell label
    housing:  { color: 0x554C42, metalness: 0.88, roughness: 0.34 },  // warm titanium shell
    dark:     { color: 0x0A0D11, metalness: 0.36, roughness: 0.44 },
    lens:     { color: 0x123A63, metalness: 0.60, roughness: 0.05 },  // sapphire
    copper:   { color: 0xC46A2A, metalness: 0.92, roughness: 0.27 },  // charging windings
    amber:    { color: 0xF3B24A, metalness: 0.40, roughness: 0.30, emissive: 0x6B4410, emissiveIntensity: 0.7 }
  };

  let renderer, scene, camera, root, raf = null;
  let parts = [];              // { group, key, seatZ, apartZ, spin, anchor, label }
  let labelHost, canvas, host;
  let ready = false;
  let progress = 0, from = 0, to = 0, tweenStart = 0, tweening = false;
  let drag = { on: false, x: 0, y: 0, az: 0, el: 0 };
  let idle = 0, visible = true, reduced = false;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const easeOut = (p) => 1 - Math.pow(1 - p, 3);
  const mat = (spec) => new THREE.MeshStandardMaterial(spec);

  /* A rounded rectangular slab — the shape almost every part in a phone is. */
  function slab(w, h, d, r, spec) {
    const s = new THREE.Shape();
    const x = -w / 2, y = -h / 2;
    s.moveTo(x, y + r);
    s.lineTo(x, y + h - r);
    s.quadraticCurveTo(x, y + h, x + r, y + h);
    s.lineTo(x + w - r, y + h);
    s.quadraticCurveTo(x + w, y + h, x + w, y + h - r);
    s.lineTo(x + w, y + r);
    s.quadraticCurveTo(x + w, y, x + w - r, y);
    s.lineTo(x + r, y);
    s.quadraticCurveTo(x, y, x, y + r);
    const bevel = Math.min(0.05, d * 0.22);
    const g = new THREE.ExtrudeGeometry(s, {
      depth: d - bevel * 2, bevelEnabled: true, bevelSize: bevel,
      bevelThickness: bevel, bevelSegments: 2, curveSegments: 8
    });
    g.translate(0, 0, -d / 2);
    g.computeVertexNormals();
    return new THREE.Mesh(g, mat(spec));
  }

  function box(w, h, d, spec) {
    return new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(spec));
  }

  /* Cylinders model screws and lenses, both of which point down the Z axis. */
  function puck(r, d, spec, seg = 20) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, d, seg), mat(spec));
    m.rotation.x = Math.PI / 2;
    return m;
  }

  function at(mesh, x, y, z) { mesh.position.set(x, y, z || 0); return mesh; }

  // ── the seven layers ───────────────────────────────────────────────────

  function buildDisplay() {
    const g = new THREE.Group();
    g.add(slab(W, H, 0.22, 0.85, M.glass));
    const screen = slab(W - 0.5, H - 0.7, 0.04, 0.6, M.screen);
    g.add(at(screen, 0, 0, 0.13));
    g.add(at(box(1.9, 0.28, 0.06, M.dark), 0, H / 2 - 0.75, 0.15));   // earpiece
    g.add(at(puck(0.13, 0.06, M.lens, 12), 1.3, H / 2 - 0.75, 0.15)); // front camera
    g.add(at(box(1.5, 1.1, 0.05, M.gold), 0.9, -H / 2 + 0.75, -0.18)); // OLED flex tail
    return g;
  }

  function buildFasteners() {
    const g = new THREE.Group();
    // midframe: four rails rather than a plate, so you can see through it
    const railY = slab(0.34, H - 1.2, 0.16, 0.12, M.steel);
    g.add(at(railY.clone(), -W / 2 + 0.3, 0, 0));
    g.add(at(railY.clone(), W / 2 - 0.3, 0, 0));
    const railX = slab(W - 0.9, 0.34, 0.16, 0.12, M.steel);
    g.add(at(railX.clone(), 0, H / 2 - 0.35, 0));
    g.add(at(railX.clone(), 0, -H / 2 + 0.35, 0));
    // shield cans over the board area
    g.add(at(slab(2.3, 1.5, 0.18, 0.18, M.nickel), -1.3, 4.4, 0));
    g.add(at(slab(1.9, 1.2, 0.18, 0.18, M.nickel), 1.4, 4.5, 0));
    // screws
    [[-2.6, 6.6], [2.6, 6.6], [-2.9, 0.4], [2.9, 0.4], [-2.6, -6.5], [2.6, -6.5]]
      .forEach(([x, y]) => {
        const s = puck(0.19, 0.20, M.gold, 14);
        g.add(at(s, x, y, 0.02));
        const slot = box(0.26, 0.05, 0.04, M.chip);
        g.add(at(slot, x, y, 0.13));
      });
    return g;
  }

  function buildBoard() {
    const g = new THREE.Group();
    const upper = slab(W - 1.0, 4.4, 0.16, 0.22, M.board);
    g.add(at(upper, 0, 4.3, 0));
    const lower = slab(W - 1.0, 3.2, 0.16, 0.22, M.board);
    g.add(at(lower, 0, 0.5, 0));
    // dies and cans
    [[-1.6, 5.2, 1.3, 1.3], [0.2, 5.3, 1.0, 1.0], [1.5, 5.2, 0.8, 0.9],
     [-1.5, 3.5, 1.1, 0.9], [0.6, 3.4, 1.6, 0.8],
     [-1.4, 1.2, 1.2, 1.0], [0.7, 1.1, 1.5, 0.9], [-1.2, -0.5, 1.0, 0.8]]
      .forEach(([x, y, w, h]) => g.add(at(box(w, h, 0.14, M.chip), x, y, 0.15)));
    // gold connectors and the board-to-board stack
    [[-2.4, 6.0], [2.4, 6.0], [2.5, 3.0], [-2.5, 1.8], [2.4, -0.6]]
      .forEach(([x, y]) => g.add(at(box(0.5, 0.9, 0.12, M.gold), x, y, 0.14)));
    g.add(at(box(1.2, 0.4, 0.30, M.gold), 0, 2.4, 0));
    return g;
  }

  function buildBattery() {
    const g = new THREE.Group();
    g.add(at(slab(W - 1.1, 7.0, 0.52, 0.28, M.cell), 0, -3.4, 0));
    g.add(at(box(W - 1.9, 0.10, 0.02, M.steel), 0, -3.4, 0.28));   // cell seam
    g.add(at(box(1.9, 0.22, 0.02, M.cellTrim), -0.9, -1.2, 0.28));  // printed label
    g.add(at(box(1.3, 0.18, 0.02, M.cellTrim), -1.2, -1.7, 0.28));
    g.add(at(box(0.9, 1.4, 0.06, M.gold), 2.6, 0.4, 0));           // battery flex
    g.add(at(box(0.7, 0.5, 0.16, M.gold), 2.6, 1.2, 0));
    return g;
  }

  function buildCameras() {
    const g = new THREE.Group();
    // rear camera module, top-left where it really lives
    const body = slab(2.7, 3.5, 0.55, 0.55, M.dark);
    g.add(at(body, -1.9, 5.2, 0));
    [[-2.4, 5.9], [-2.4, 4.5]].forEach(([x, y]) => {
      g.add(at(puck(0.62, 0.42, M.gold, 26), x, y, 0.10));
      g.add(at(puck(0.44, 0.46, M.lens, 26), x, y, 0.16));
      g.add(at(puck(0.16, 0.48, M.amber, 14), x - 0.16, y + 0.16, 0.20));
    });
    g.add(at(puck(0.26, 0.40, M.amber, 16), -1.0, 5.2, 0.12));      // flash
    // taptic engine and loudspeaker down at the bottom
    g.add(at(slab(2.6, 1.3, 0.52, 0.16, M.steel), -0.9, -6.1, 0));
    g.add(at(box(1.8, 0.7, 0.30, M.chip), -0.9, -6.1, 0.20));
    g.add(at(slab(1.7, 1.5, 0.52, 0.20, M.dark), 2.0, -6.0, 0));
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      g.add(at(puck(0.08, 0.06, M.chip, 8), 1.6 + i * 0.4, -6.4 + j * 0.4, 0.28));
    }
    return g;
  }

  function buildCoil() {
    const g = new THREE.Group();
    [1.55, 1.25, 0.95, 0.65].forEach(r => {
      g.add(at(new THREE.Mesh(new THREE.TorusGeometry(r, 0.055, 8, 56), mat(M.copper)), 0, -1.2, 0));
    });
    g.add(at(box(1.6, 0.10, 0.06, M.copper), 1.9, -0.4, 0));         // coil lead
    g.add(at(box(0.8, 0.4, 0.10, M.gold), 2.8, -0.4, 0));
    g.add(at(box(2.8, 0.55, 0.06, M.nickel), -1.7, 2.3, 0));         // NFC ribbon
    return g;
  }

  function buildHousing() {
    const g = new THREE.Group();
    g.add(slab(W + 0.18, H + 0.18, 0.80, 0.95, M.housing));
    g.add(at(slab(W - 0.5, H - 0.5, 0.10, 0.7, M.dark), 0, 0, 0.36)); // cavity floor
    const bump = slab(2.9, 3.7, 0.34, 0.85, M.dark);
    g.add(at(bump, -1.9, 5.1, -0.52));                                // camera bump
    [[-2.5, 5.8], [-2.5, 4.4], [-1.2, 5.1]].forEach(([x, y]) =>
      g.add(at(puck(0.42, 0.24, M.dark, 20), x, y, -0.66)));
    // antenna bands, inset into the long edges rather than proud of them
    [5.4, -5.4].forEach(y => {
      g.add(at(box(0.16, 0.9, 0.84, M.steel), -(W + 0.18) / 2 + 0.06, y, 0));
      g.add(at(box(0.16, 0.9, 0.84, M.steel), (W + 0.18) / 2 - 0.06, y, 0));
    });
    return g;
  }

  /* Front of the stack to the back: seatZ is where the part sits in the
     assembled device, apartZ where it travels to. */
  const LAYERS = [
    { key: 'display', build: buildDisplay,   seatZ:  0.30, apartZ:  8.4, spin: -0.05 },
    { key: null,      build: buildFasteners, seatZ:  0.14, apartZ:  5.6, spin:  0.04 },
    { key: 'logic',   build: buildBoard,     seatZ:  0.02, apartZ:  2.8, spin: -0.03 },
    { key: 'battery', build: buildBattery,   seatZ: -0.10, apartZ:  0.0, spin:  0.02 },
    { key: 'camera',  build: buildCameras,   seatZ: -0.16, apartZ: -2.8, spin: -0.04 },
    { key: null,      build: buildCoil,      seatZ: -0.24, apartZ: -5.6, spin:  0.05 },
    { key: 'chassis', build: buildHousing,   seatZ: -0.34, apartZ: -8.4, spin: -0.02 }
  ];

  /* Callouts stand off the right-hand edge of the stack. Local +Y runs along
     the device's length, which is left-to-right on screen once it is lying
     flat, so this is simply how far past the end of each plate its chip sits.
     The plates are already separated vertically, so nothing else is needed to
     keep the five of them apart. */
  const LABEL_REACH = H / 2 + 0.8;

  /* Each callout is tinted to the material of the part it names, so the chip
     and the object it points at are obviously the same thing. */
  const LABEL_ACCENT = {
    display: '#2F7C93', logic: '#3A5EA8', battery: '#555C55',
    camera: '#A87423', chassis: '#8A6A44'
  };

  const LABEL_TEXT = {
    display: 'Display', logic: 'Board', battery: 'Battery',
    camera: 'Cameras', chassis: 'Chassis'
  };

  function webglAvailable() {
    try {
      const c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl')));
    } catch (e) { return false; }
  }

  function buildScene() {
    scene = new THREE.Scene();
    root = new THREE.Group();
    // The device is modelled portrait and face-on. This lays it flat on the
    // bench in landscape — its length runs across the stage, its width into
    // it, and its thickness axis points straight up — so the layers stack
    // like a sandwich instead of fanning sideways.
    root.rotation.set(-Math.PI / 2, 0, -Math.PI / 2);
    scene.add(root);

    // Bright sky over a warm ivory floor: the parts sit on a white stage, so
    // the scene has to be lit like a lightbox rather than a dark bench.
    scene.add(new THREE.HemisphereLight(0xFFF7EA, 0xE3DCCC, 0.62));
    const key = new THREE.DirectionalLight(0xFFFAF0, 0.90); key.position.set(11, 13, 16);
    // A cool fill opposite a warm rim: the cross-light is what separates
    // brushed steel from gold from copper instead of flattening them.
    const fill = new THREE.DirectionalLight(0x8FB2CE, 0.28); fill.position.set(-13, -5, 9);
    const rim = new THREE.PointLight(0xE9A722, 0.55, 110); rim.position.set(-16, 10, -7);
    scene.add(key, fill, rim);

    parts = LAYERS.map((spec, i) => {
      const group = spec.build();
      group.position.z = spec.seatZ;
      root.add(group);
      return {
        key: spec.key, group, i,
        seatZ: spec.seatZ, apartZ: spec.apartZ, spin: spec.spin,
        anchor: new THREE.Vector3(),
        label: spec.key ? makeLabel(spec.key) : null
      };
    });
  }

  function makeLabel(key) {
    const el = document.createElement('div');
    el.className = 'td-label';
    el.style.setProperty('--td-accent', LABEL_ACCENT[key]);
    el.innerHTML = `<span class="td-dot"></span><span class="td-stem"></span><span class="td-txt">
      <span class="td-name">${LABEL_TEXT[key]}</span>
      <span class="td-val" data-part3d="${key}">₹0</span></span>`;
    labelHost.appendChild(el);
    return el;
  }

  function resize() {
    if (!renderer || !host) return;
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  function placeCamera(t) {
    const lerp = (a, b) => a + (b - a) * t;
    const r = lerp(SEAT.r, APART.r);
    const az = lerp(SEAT.az, APART.az) + drag.az + Math.sin(idle) * 0.10 * (1 - drag.on);
    const el = clamp(lerp(SEAT.el, APART.el) + drag.el, -0.7, 0.9);
    camera.position.set(
      r * Math.sin(az) * Math.cos(el),
      r * Math.sin(el),
      r * Math.cos(az) * Math.cos(el)
    );
    // Aimed a little right of the stack as it opens, which slides the plates
    // left and leaves the callout column its own room.
    camera.lookAt(lerp(0, 2.4), 0, 0);
  }

  /* Labels are HTML, so each frame their anchor is projected into the canvas
     box. Anchors ride the part's right edge and only show once apart. */
  function placeLabels(t) {
    const w = host.clientWidth, h = host.clientHeight;
    root.updateMatrixWorld(true);
    parts.forEach(p => {
      if (!p.label) return;
      if (t < 0.35) { p.label.style.opacity = '0'; return; }
      p.anchor.set(0, LABEL_REACH, p.group.position.z);
      root.localToWorld(p.anchor);          // the device is turned; the anchor turns with it
      p.anchor.project(camera);
      const x = (p.anchor.x * 0.5 + 0.5) * w;
      const y = (-p.anchor.y * 0.5 + 0.5) * h;
      p.label.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(0, -50%)`;
      p.label.style.opacity = String(clamp((t - 0.35) / 0.3, 0, 1));
    });
  }

  function apply(t) {
    parts.forEach(p => {
      // Each part leaves a beat after the one in front of it.
      const local = easeOut(clamp((t - p.i * 0.07) / 0.6, 0, 1));
      p.group.position.z = p.seatZ + (p.apartZ - p.seatZ) * local;
      p.group.rotation.z = p.spin * local;
    });
    placeCamera(easeOut(t));
    placeLabels(t);
  }

  function frame(now) {
    raf = null;
    if (tweening) {
      const p = clamp((now - tweenStart) / EXPLODE_MS, 0, 1);
      progress = from + (to - from) * p;
      if (p >= 1) { progress = to; tweening = false; }
    }
    if (!drag.on && !reduced) idle += 0.0022;
    apply(progress);
    renderer.render(scene, camera);
    /* The slow idle drift is worth a frame only while somebody is actually
       at the machine. Tweens and drags always finish; everything else stops
       with the activity clock, and `raf` is cleared so kick() can restart
       the chain rather than believing one is already pending. */
    if (tweening || drag.on || (visible && !reduced && Activity.active()))
      raf = requestAnimationFrame(frame);
    else
      raf = null;
  }

  function kick() { if (raf === null) raf = requestAnimationFrame(frame); }
  Activity.onWake(kick);

  function tweenTo(target) {
    if (reduced) { progress = target; apply(progress); renderer.render(scene, camera); return; }
    from = progress; to = target; tweenStart = performance.now(); tweening = true;
    kick();
  }

  function bindDrag() {
    const down = (e) => {
      drag.on = true; drag.x = e.clientX; drag.y = e.clientY;
      canvas.setPointerCapture?.(e.pointerId);
      kick();
    };
    const move = (e) => {
      if (!drag.on) return;
      // Negated so the device turns with the pointer: sweeping right swings
      // the camera left, which carries the model right.
      drag.az -= (e.clientX - drag.x) * 0.006;
      drag.el += (e.clientY - drag.y) * 0.004;
      drag.el = clamp(drag.el, -0.55, 0.75);
      drag.x = e.clientX; drag.y = e.clientY;
      kick();
    };
    const up = (e) => { drag.on = false; canvas.releasePointerCapture?.(e.pointerId); };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
  }

  function init() {
    if (ready) return true;
    if (typeof THREE === 'undefined' || !webglAvailable()) return false;
    host = document.getElementById('teardown-3d');
    canvas = document.getElementById('teardown-canvas');
    labelHost = document.getElementById('teardown-labels');
    if (!host || !canvas || !labelHost) return false;

    /* antialias and a 2x pixel ratio are both pure fragment cost, and this is
       a lightbox render of flat plates where neither earns its keep on a weak
       GPU. 1.5x is the same cap the cursor grid and the ribbon already use. */
    const lowfi = document.documentElement.classList.contains('lowfi');
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: !lowfi, alpha: true,
                                           powerPreference: 'low-power' });
    } catch (e) { return false; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowfi ? 1 : 1.5));
    renderer.outputEncoding = THREE.sRGBEncoding;
    // Filmic roll-off: without it the specular on the glass clips to white and
    // the screen reads as lit rather than off.
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.00;

    camera = new THREE.PerspectiveCamera(34, 1, 0.1, 300);
    reduced = prefersReducedMotion();
    buildScene();

    host.classList.remove('hidden');
    const svg = document.getElementById('phone-shell');
    if (svg) svg.classList.add('hidden');
    const stage = document.getElementById('disassembly-stage-container');
    if (stage) stage.classList.add('stage-light');

    resize();
    if (window.ResizeObserver) new ResizeObserver(() => { resize(); kick(); }).observe(host);
    else window.addEventListener('resize', () => { resize(); kick(); });

    // Only spin while it is actually on screen and the tab is in front.
    if (window.IntersectionObserver) {
      new IntersectionObserver((es) => {
        visible = es[0].isIntersecting;
        if (visible) kick();
      }, { threshold: 0.05 }).observe(host);
    }
    document.addEventListener('visibilitychange', () => {
      visible = !document.hidden && visible;
      if (!document.hidden) kick();
    });

    bindDrag();
    ready = true;
    apply(0);
    renderer.render(scene, camera);
    kick();
    return true;
  }

  return {
    init,
    get ready() { return ready; },
    get exploded() { return progress > 0.5; },
    explode() { tweenTo(1); },
    assemble() { drag.az = 0; drag.el = 0; tweenTo(0); },
    /* Snap without animating — used when a grade changes after a teardown. */
    setValue(key, text) {
      const el = labelHost && labelHost.querySelector(`[data-part3d="${key}"]`);
      if (el) el.textContent = text;
    },
    durationMs: EXPLODE_MS
  };
})();


/* ── 6c. Teardown separation ─────────────────────────────────────────────
   Two renderers, one script. When WebGL is up, Teardown3D pulls the parts
   apart in real 3D; otherwise the SVG does the same move in two dimensions
   (.exploded drops the translate holding each part inside the phone). The
   figures, the flash and the timing are shared, so the sequence reads the
   same either way. Skipped outright under prefers-reduced-motion. */

const SETTLED_HINT = 'Every part separated and valued at today’s component spot rates.';

const isTornDown = () => {
  if (Teardown3D.ready) return Teardown3D.exploded;
  const phone = document.getElementById('phone-explode');
  return !!phone && phone.classList.contains('exploded');
};

/* One part figure, written wherever it is currently shown. */
function setPartValue(key, text) {
  const el = document.getElementById('ex-' + key);
  if (el) el.textContent = text;
  if (Teardown3D.ready) Teardown3D.setValue(key, text);
}

function countUpRupees(key, target, dur = 700) {
  const t0 = performance.now();
  const step = (t) => {
    const p = Math.min((t - t0) / dur, 1);
    const eased = 1 - Math.pow(1 - p, 3);
    setPartValue(key, '₹' + Math.round(target * eased).toLocaleString('en-IN'));
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function playExplosion(q, onSettled) {
  const use3D = Teardown3D.ready;
  const phone = document.getElementById('phone-explode');
  const hint = document.getElementById('explode-hint');
  const price = (key) => '₹' + q.vals[key].toLocaleString('en-IN');
  if (!use3D && !phone) { onSettled(); return; }

  const separate = () => {
    if (use3D) Teardown3D.explode();
    else phone.classList.add('exploded');
  };

  if (prefersReducedMotion()) {
    EXPLODE_PARTS.forEach(([, key]) => setPartValue(key, price(key)));
    separate();
    if (hint) hint.textContent = SETTLED_HINT;
    onSettled();
    return;
  }

  if (!use3D) phone.classList.remove('exploded');
  if (hint) hint.textContent = 'Releasing screws and separating the stack…';

  // Straight into the separation — no wind-up.
  requestAnimationFrame(() => {
    separate();

    // Each figure lands just as its part finishes travelling.
    EXPLODE_PARTS.forEach(([, key], i) => {
      setTimeout(() => countUpRupees(key, q.vals[key], 620), 380 + i * 90);
    });
  });

  setTimeout(() => {
    if (hint) hint.textContent = SETTLED_HINT;
    onSettled();
  }, (use3D ? Teardown3D.durationMs : 1560) + 120);
}


/* ── 6d. Teardown ────────────────────────────────────────────────────────
   runDisassembly() locks the quote and starts the separation; the badge,
   ledger note and trend chart are settled by applyTeardownResults(). */

function runDisassembly() {
  if (S.tearingDown) return;              // a teardown is mid-flight; let it land
  const q = refreshGradeEstimate();
  S.currentQuotedModel = q.model;
  S.tearingDown = true;

  const stage = document.getElementById('disassembly-stage-container');
  if (stage) stage.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });

  const badge = document.getElementById('dis-badge');
  if (badge) {
    badge.textContent = 'Separating hardware…';
    badge.className = 'text-xs font-bold px-2.5 py-1 rounded-full bg-amber-100 text-amber-800';
  }

  // The quote is the seller's record, so it lands whether or not they stay to
  // watch the animation out.
  const quotes = window.DB.get('quotes', []);
  const existingIdx = quotes.findIndex(x => x.title === q.model);
  if (existingIdx >= 0) {
    quotes[existingIdx].price = q.net;
    quotes[existingIdx].condition = q.band.cond;
  } else {
    quotes.unshift({ id: 'q-' + Date.now(), title: q.model, condition: q.band.cond, price: q.net, status: 'Quote Locked', hub: 'Bhatpara Central' });
  }
  window.DB.set('quotes', quotes);

  playExplosion(q, () => { S.tearingDown = false; applyTeardownResults(q); });
}

function applyTeardownResults(q) {
  const badge = document.getElementById('dis-badge');
  if (badge) {
    badge.textContent = '✓ Hardware Disassembled';
    badge.className = 'text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800';
  }

  const ageLabel = document.getElementById('bom-age-label');
  if (ageLabel) {
    ageLabel.textContent =
      `Quote locked · Age ${q.ageMonths} months (${q.buyYear}) · Grade ${q.band.label} ${q.pct}/100 · Fee 18%`;
  }

  renderTrendChartRealistic(q.brand, q.mult, q.ageMonths, q.vals);
  toast(`Teardown calculated for ${q.model}: ₹${q.net.toLocaleString('en-IN')}`);
}


function renderTrendChartRealistic(brand, mult, ageMonths, vals) {
  const b = BOM_BASE[brand] || BOM_BASE.realme;
  const labels = ['W1 May', 'W2 May', 'W3 May', 'W4 May', 'W1 Jun', 'W2 Jun', 'W3 Jun', 'W4 Jun', 'W1 Jul', 'W2 Jul', 'W3 Jul', 'W4 Jul'];

  // If actual teardown vals provided, use as W1 (matches BOM panel exactly)
  // Otherwise fall back to BOM_BASE × mult estimate
  const w1Display = (vals && vals.display  != null) ? vals.display  : Math.round(b.display  * mult);
  const w1Logic   = (vals && vals.logic    != null) ? vals.logic    : Math.round(b.logic    * mult);
  const w1Camera  = (vals && vals.camera   != null) ? vals.camera   : Math.round(b.camera   * mult);
  const w1Battery = (vals && vals.battery  != null) ? vals.battery  : Math.round(b.battery  * mult);

  const simulateCurve = (w1, volatility) => [
    w1,
    Math.round(w1 * 1.00 + Math.sin(1) * volatility),
    Math.round(w1 * 0.98),
    Math.round(w1 * 0.99 + Math.cos(2) * volatility),
    Math.round(w1 * 0.97),
    Math.round(w1 * 0.95),
    Math.round(w1 * 0.94 - volatility),
    Math.round(w1 * 0.92),
    Math.round(w1 * 0.93 + volatility * 0.5),
    Math.round(w1 * 0.90),
    Math.round(w1 * 0.88),
    Math.round(w1 * 0.86)
  ];

  // Palette validated for CVD + contrast on white (dataviz six-checks); the one
  // floor-band pair (sky/purple) is disambiguated by distinct point markers.
  const gradFill = (hex) => (ctx) => {
    const { chart } = ctx;
    const { ctx: c, chartArea } = chart;
    if (!chartArea) return hex + '14';
    const g = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
    g.addColorStop(0, hex + '2e');
    g.addColorStop(1, hex + '00');
    return g;
  };

  const mkSeries = (label, data, hex, pointStyle) => ({
    label, data,
    borderColor: hex,
    backgroundColor: gradFill(hex),
    pointBackgroundColor: hex,
    pointBorderColor: '#ffffff',
    pointBorderWidth: 1.5,
    pointStyle,
    fill: true,
    tension: 0.35,
    borderWidth: 2,
    pointRadius: 3,
    pointHoverRadius: 6,
    pointHitRadius: 14
  });

  const ds = [
    mkSeries('Display Panel',  simulateCurve(w1Display, Math.max(50, w1Display * 0.03)), '#284139', 'circle'),
    mkSeries('Logic Board',    simulateCurve(w1Logic,   Math.max(80, w1Logic   * 0.03)), '#F8D794', 'rectRot'),
    mkSeries('Camera Module',  simulateCurve(w1Camera,  Math.max(40, w1Camera  * 0.02)), '#809076', 'triangle'),
    mkSeries('Battery Cell',   simulateCurve(w1Battery, Math.max(20, w1Battery * 0.02)), '#B86830', 'rect')
  ];

  if (S.chartInst) S.chartInst.destroy();
  const ctx = document.getElementById('trend-chart').getContext('2d');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  S.chartInst = new Chart(ctx, {
    type: 'line',
    data: { labels, datasets: ds },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      animation: (reduceMotion || document.documentElement.classList.contains('lowfi')) ? false : {
        duration: 900,
        easing: 'easeOutQuart',
        delay: (c) => (c.type === 'data' && c.mode === 'default') ? c.dataIndex * 40 + c.datasetIndex * 140 : 0
      },
      transitions: { active: { animation: { duration: 180 } } },
      plugins: {
        legend: { position: 'top', labels: { usePointStyle: true, boxWidth: 8, boxHeight: 8, font: { size: 11, weight: 'bold' }, color: '#414841' } },
        tooltip: {
          backgroundColor: '#111A19',
          titleColor: '#F8F6F0',
          bodyColor: '#DEDDD1',
          padding: 12,
          cornerRadius: 10,
          boxPadding: 4,
          usePointStyle: true,
          callbacks: {
            label: (ctx) => ` ${ctx.dataset.label}: ₹${ctx.parsed.y.toLocaleString('en-IN')}`
          }
        }
      },
      scales: {
        y: { grid: { color: '#EFEDE4' }, border: { display: false }, ticks: { color: '#6E756C', callback: v => '₹' + (v / 1000).toFixed(1) + 'k' } },
        x: { grid: { display: false }, border: { display: false }, ticks: { color: '#6E756C', font: { size: 10 } } }
      }
    }
  });
}

function filterChart(idx) {
  if (!S.chartInst) return;
  document.querySelectorAll('#trend-chips .brand-pill').forEach(b => b.classList.remove('active'));
  event.target.classList.add('active');
  if (idx === 'all') S.chartInst.data.datasets.forEach(d => d.hidden = false);
  else S.chartInst.data.datasets.forEach((d, i) => d.hidden = i !== idx);
  S.chartInst.update();
}


/* ── 6e. Device type toggle ─────────────────────────────────────────────── */

function setDeviceType(type) {
  const phoneSec = document.getElementById('phone-sell-section');
  const laptopSec = document.getElementById('laptop-sell-section');
  const tabletSec = document.getElementById('tablet-sell-section');
  const btnPhone = document.getElementById('dtype-phone');
  const btnLaptop = document.getElementById('dtype-laptop');
  const btnTablet = document.getElementById('dtype-tablet');
  const activeCls = 'px-4 sm:px-6 py-2.5 rounded-xl font-bold text-xs sm:text-sm bg-[#284139] text-white shadow-sm transition-all';
  const idleCls = 'px-4 sm:px-6 py-2.5 rounded-xl font-bold text-xs sm:text-sm text-slate-600 hover:text-slate-900 transition-all';

  if (phoneSec) phoneSec.classList.toggle('hidden', type !== 'phone');
  if (laptopSec) laptopSec.classList.toggle('hidden', type !== 'laptop');
  if (tabletSec) tabletSec.classList.toggle('hidden', type !== 'tablet');
  if (btnPhone) btnPhone.className = type === 'phone' ? activeCls : idleCls;
  if (btnLaptop) btnLaptop.className = type === 'laptop' ? activeCls : idleCls;
  if (btnTablet) btnTablet.className = type === 'tablet' ? activeCls : idleCls;

  if (type === 'phone') {
    resetSellAndDisassembleToDefault();
  } else if (type === 'laptop') {
    resetLaptopToDefault();
    setTimeout(function() { initLaptopTeardown3D(); }, 120);
  } else if (type === 'tablet') {
    if (typeof resetTabletToDefault === 'function') resetTabletToDefault();
    setTimeout(function() { if (typeof initTabletTeardown3D === 'function') initTabletTeardown3D(); }, 120);
  }
}

/* ─────────────────────────────────────────────────────────────────────────
   LAPTOP ENGINE — Catalog, BOM, 3D Teardown & Valuation
   ───────────────────────────────────────────────────────────────────────── */

const LAPTOP_BRANDS = {
  apple_mac: [
    'MacBook Air 15" M3 (2024)', 'MacBook Air 13" M3 (2024)', 'MacBook Pro 16" M3 Pro (2024)',
    'MacBook Pro 14" M3 (2024)', 'MacBook Air 13" M2 (2022)', 'MacBook Pro 16" M2 Pro (2023)',
    'MacBook Pro 14" M2 Pro (2023)', 'MacBook Air M1 (2020)', 'MacBook Pro 13" M1 (2020)',
    'MacBook Pro 16" Intel i9 (2019)', 'MacBook Air 13" Intel i5 (2020)', 'MacBook 12" (2017 Vintage)'
  ],
  dell: [
    'Dell XPS 15 (2024, RTX 4070)', 'Dell XPS 13 Plus (2024)', 'Dell XPS 15 (2022, i9)',
    'Dell Alienware m16 R2 (2024)', 'Dell Latitude 7440 (2023)', 'Dell Inspiron 16 Plus (2023)',
    'Dell G15 Gaming (RTX 3060)', 'Dell Precision 5680 (2023)', 'Dell XPS 17 (2021, i7)',
    'Dell Inspiron 15 3520 (2022)', 'Dell XPS 13 (2018 Vintage)'
  ],
  hp: [
    'HP Spectre x360 14" (2024)', 'HP Envy 16 (2024)', 'HP EliteBook 840 G10 (2023)',
    'HP Omen 16 (RTX 4070)', 'HP ProBook 450 G10 (2023)', 'HP Pavilion 15 (i7-1355U)',
    'HP Dragonfly Pro (2023)', 'HP ZBook Studio G10 (2023)', 'HP Spectre x360 13" (2021)',
    'HP Victus 15 (RTX 3050)', 'HP EliteBook 840 G5 (2018 Legacy)'
  ],
  lenovo: [
    'Lenovo ThinkPad X1 Carbon Gen 12 (2024)', 'Lenovo ThinkPad T14s Gen 5 (2024)',
    'Lenovo Yoga 9i Gen 9 (2024)', 'Lenovo LOQ 15 (RTX 4060)', 'Lenovo IdeaPad Slim 5i (2024)',
    'Lenovo Legion Pro 7i Gen 9 (RTX 4080)', 'Lenovo ThinkPad X1 Extreme Gen 5 (2022)',
    'Lenovo Yoga Slim 7 Pro (2022)', 'Lenovo IdeaPad Gaming 3 (RTX 3050)',
    'Lenovo ThinkPad E14 Gen 5 (2023)', 'Lenovo ThinkPad X220 (2011 Vintage)'
  ],
  asus: [
    'ASUS ROG Zephyrus G16 (2024, RTX 4090)', 'ASUS ProArt Studiobook 16 (RTX 4070)',
    'ASUS Vivobook Pro 15 OLED (2024)', 'ASUS ROG Strix G18 (RTX 4060)',
    'ASUS ZenBook 14 OLED (2024)', 'ASUS TUF Gaming F15 (RTX 3050)',
    'ASUS ExpertBook B9 (2023)', 'ASUS Chromebook Flip C436', 'ASUS VivoBook 15 (i5-1135G7)'
  ],
  acer: [
    'Acer Swift X 14 (RTX 4070, 2024)', 'Acer Predator Helios 16 (RTX 4080)',
    'Acer ConceptD 7 Pro (RTX 4090)', 'Acer Nitro 5 (RTX 3060)', 'Acer Aspire 5 (i7-1255U)',
    'Acer TravelMate P6 (2023)', 'Acer Swift Go 14 (2023)', 'Acer Chromebook 516 GE'
  ],
  microsoft: [
    'Surface Laptop 7 15" (2024)', 'Surface Laptop 7 13.8" (2024)', 'Surface Pro 11" (2024)',
    'Surface Laptop Studio 2 (2023)', 'Surface Laptop 5 13.5" (2022)', 'Surface Pro 9 (2022)',
    'Surface Book 3 (2020)', 'Surface Laptop 3 (2019 Vintage)'
  ],
  msi: [
    'MSI Titan GT77 HX (RTX 4090)', 'MSI Raider GE78 HX (2024)', 'MSI Stealth 16 Studio',
    'MSI Prestige 14 AI+ (2024)', 'MSI Creator Z16 (RTX 3060)', 'MSI Vector GP76 (RTX 3070)'
  ]
};

const LAPTOP_MSRP = {
  'MacBook Air 15" M3 (2024)': 134900,
  'MacBook Air 13" M3 (2024)': 114900,
  'MacBook Pro 16" M3 Pro (2024)': 249900,
  'MacBook Pro 14" M3 (2024)': 168900,
  'MacBook Air 13" M2 (2022)': 99900,
  'MacBook Pro 16" M2 Pro (2023)': 249900,
  'MacBook Pro 14" M2 Pro (2023)': 199900,
  'MacBook Air M1 (2020)': 84900,
  'MacBook Pro 13" M1 (2020)': 119900,
  'MacBook Pro 16" Intel i9 (2019)': 80000,
  'MacBook Air 13" Intel i5 (2020)': 55000,
  'MacBook 12" (2017 Vintage)': 25000,
  'Dell XPS 15 (2024, RTX 4070)': 189990,
  'Dell XPS 13 Plus (2024)': 149990,
  'Dell XPS 15 (2022, i9)': 139990,
  'Dell Alienware m16 R2 (2024)': 229990,
  'Dell Latitude 7440 (2023)': 129990,
  'Dell Inspiron 16 Plus (2023)': 89990,
  'Dell G15 Gaming (RTX 3060)': 79990,
  'Dell Precision 5680 (2023)': 189990,
  'Dell XPS 17 (2021, i7)': 120000,
  'Dell Inspiron 15 3520 (2022)': 54990,
  'Dell XPS 13 (2018 Vintage)': 40000,
  'HP Spectre x360 14" (2024)': 189990,
  'HP Envy 16 (2024)': 129990,
  'HP EliteBook 840 G10 (2023)': 139990,
  'HP Omen 16 (RTX 4070)': 159990,
  'HP ProBook 450 G10 (2023)': 79990,
  'HP Pavilion 15 (i7-1355U)': 64990,
  'HP Dragonfly Pro (2023)': 189990,
  'HP ZBook Studio G10 (2023)': 249990,
  'HP Spectre x360 13" (2021)': 90000,
  'HP Victus 15 (RTX 3050)': 64990,
  'HP EliteBook 840 G5 (2018 Legacy)': 35000,
  'Lenovo ThinkPad X1 Carbon Gen 12 (2024)': 189990,
  'Lenovo ThinkPad T14s Gen 5 (2024)': 129990,
  'Lenovo Yoga 9i Gen 9 (2024)': 159990,
  'Lenovo LOQ 15 (RTX 4060)': 89990,
  'Lenovo IdeaPad Slim 5i (2024)': 59990,
  'Lenovo Legion Pro 7i Gen 9 (RTX 4080)': 279990,
  'Lenovo ThinkPad X1 Extreme Gen 5 (2022)': 180000,
  'Lenovo Yoga Slim 7 Pro (2022)': 99990,
  'Lenovo IdeaPad Gaming 3 (RTX 3050)': 64990,
  'Lenovo ThinkPad E14 Gen 5 (2023)': 84990,
  'Lenovo ThinkPad X220 (2011 Vintage)': 12000,
  'ASUS ROG Zephyrus G16 (2024, RTX 4090)': 279990,
  'ASUS ProArt Studiobook 16 (RTX 4070)': 229990,
  'ASUS Vivobook Pro 15 OLED (2024)': 89990,
  'ASUS ROG Strix G18 (RTX 4060)': 139990,
  'ASUS ZenBook 14 OLED (2024)': 79990,
  'ASUS TUF Gaming F15 (RTX 3050)': 64990,
  'ASUS ExpertBook B9 (2023)': 129990,
  'ASUS Chromebook Flip C436': 45000,
  'ASUS VivoBook 15 (i5-1135G7)': 49990,
  'Acer Swift X 14 (RTX 4070, 2024)': 129990,
  'Acer Predator Helios 16 (RTX 4080)': 199990,
  'Acer ConceptD 7 Pro (RTX 4090)': 329990,
  'Acer Nitro 5 (RTX 3060)': 79990,
  'Acer Aspire 5 (i7-1255U)': 54990,
  'Acer TravelMate P6 (2023)': 89990,
  'Acer Swift Go 14 (2023)': 74990,
  'Acer Chromebook 516 GE': 52990,
  'Surface Laptop 7 15" (2024)': 189990,
  'Surface Laptop 7 13.8" (2024)': 159990,
  'Surface Pro 11" (2024)': 179990,
  'Surface Laptop Studio 2 (2023)': 219990,
  'Surface Laptop 5 13.5" (2022)': 109990,
  'Surface Pro 9 (2022)': 139990,
  'Surface Book 3 (2020)': 120000,
  'Surface Laptop 3 (2019 Vintage)': 55000,
  'MSI Titan GT77 HX (RTX 4090)': 399990,
  'MSI Raider GE78 HX (2024)': 249990,
  'MSI Stealth 16 Studio': 199990,
  'MSI Prestige 14 AI+ (2024)': 149990,
  'MSI Creator Z16 (RTX 3060)': 129990,
  'MSI Vector GP76 (RTX 3070)': 139990
};

const LAPTOP_COMPONENT_WEIGHTS = {
  motherboard: 0.35,
  display:     0.22,
  battery:     0.12,
  storage:     0.13,
  ram:         0.10,
  chassis:     0.08
};

const LAPTOP_GRADE_GROUPS = [
  {
    key: 'display', part: 'display', weight: 0.25,
    icon: 'fa-display', title: 'Display / Screen', sub: 'How does the panel look?',
    options: [
      { v: 'flawless', label: 'Flawless',         desc: 'No dead pixels, no scratches',      mult: 1.00 },
      { v: 'light',    label: 'Light scratches',   desc: 'Faint marks, not visible in use',   mult: 0.86 },
      { v: 'deep',     label: 'Deep scratches',    desc: 'Visible marks on glass',            mult: 0.65 },
      { v: 'cracked',  label: 'Cracked / broken',  desc: 'Panel cracked or delaminated',      mult: 0.32 },
      { v: 'dead',     label: 'Dead / no display', desc: 'Backlight failed or panel dead',    mult: 0.12 }
    ]
  },
  {
    key: 'chassis', part: 'chassis', weight: 0.15,
    icon: 'fa-layer-group', title: 'Body / Chassis', sub: 'What is the body condition?',
    options: [
      { v: 'mint',   label: 'Mint',          desc: 'No dents or scratches',             mult: 1.00 },
      { v: 'scuffs', label: 'Minor scuffs',   desc: 'Small marks on edges/lid',          mult: 0.88 },
      { v: 'dents',  label: 'Dents or bends', desc: 'Noticeable damage to frame',        mult: 0.62 },
      { v: 'severe', label: 'Severe damage',  desc: 'Cracked casing, broken hinges',     mult: 0.30 }
    ]
  },
  {
    key: 'battery', part: 'battery', weight: 0.20,
    icon: 'fa-battery-three-quarters', title: 'Battery', sub: 'What is the battery health?',
    options: [
      { v: 'high',    label: '85% or above',       desc: 'Near-new capacity',                 mult: 1.00 },
      { v: 'mid',     label: '70 to 84%',          desc: 'Normal for age',                    mult: 0.75 },
      { v: 'low',     label: 'Below 70%',          desc: 'Reduced runtime',                   mult: 0.45 },
      { v: 'service', label: 'Swelling / failing', desc: 'Needs immediate replacement',       mult: 0.15 }
    ]
  },
  {
    key: 'keyboard', part: 'chassis', weight: 0.10,
    icon: 'fa-keyboard', title: 'Keyboard & Trackpad', sub: 'Do all keys and trackpad work?',
    options: [
      { v: 'perfect', label: 'All perfect',         desc: 'Every key and gesture works',       mult: 1.00 },
      { v: 'worn',    label: 'Worn keycaps',         desc: 'Legends faded but functional',      mult: 0.88 },
      { v: 'sticky',  label: 'Sticky / dead keys',  desc: 'One or more keys malfunction',      mult: 0.55 },
      { v: 'broken',  label: 'Trackpad broken',     desc: 'Trackpad non-functional',           mult: 0.40 }
    ]
  },
  {
    key: 'logic', part: 'motherboard', weight: 0.30,
    icon: 'fa-microchip', title: 'CPU / Motherboard', sub: 'How does the system perform?',
    options: [
      { v: 'ok',       label: 'Boots, runs fine',   desc: 'All ports and sensors respond',    mult: 1.00 },
      { v: 'minor',    label: 'Minor issues',        desc: 'Minor thermal throttling or lag',  mult: 0.80 },
      { v: 'unstable', label: 'Unstable / crashes',  desc: 'BSODs or system hangs under load',mult: 0.48 },
      { v: 'dead',     label: 'Will not boot',       desc: 'No POST, no display, no power',   mult: 0.15 }
    ]
  }
];

const LAPTOP_GRADE_BANDS = [
  { min: 95, label: 'Mint',      cond: 'flawless', ring: '#F8D794' },
  { min: 82, label: 'Excellent', cond: 'flawless', ring: '#CFB98C' },
  { min: 68, label: 'Good',      cond: 'good',     ring: '#809076' },
  { min: 48, label: 'Fair',      cond: 'cracked',  ring: '#E5A876' },
  { min: 0,  label: 'Salvage',   cond: 'dead',     ring: '#D2874C' }
];

const LP_EXPLODE_PARTS = [
  ['lp-ex-display',     'display',     'Display Panel',   'fa-display'],
  ['lp-ex-motherboard', 'motherboard', 'Motherboard',     'fa-microchip'],
  ['lp-ex-battery',     'battery',     'Battery Pack',    'fa-battery-three-quarters'],
  ['lp-ex-storage',     'storage',     'SSD Storage',     'fa-hard-drive'],
  ['lp-ex-ram',         'ram',         'RAM Module',      'fa-memory'],
  ['lp-ex-chassis',     'chassis',     'Chassis & Frame', 'fa-crop-simple']
];

const defaultLaptopGrades = function() {
  return LAPTOP_GRADE_GROUPS.reduce(function(acc, g) { acc[g.key] = g.options[0].v; return acc; }, {});
};

const lpGradeOption = function(g) {
  return g.options.find(function(o) { return o.v === S.lpGrades[g.key]; }) || g.options[0];
};

S.lpGrades = {};
S.lpTearingDown = false;
S.lpCurrentModel = '';
S.lpChartInst = null;

function updateLaptopModels() {
  var brand = document.getElementById('lp-brand').value;
  var sel = document.getElementById('lp-model');
  sel.innerHTML = '<option value="" disabled selected>(Choose Model)</option>';
  if (brand && LAPTOP_BRANDS[brand]) {
    LAPTOP_BRANDS[brand].forEach(function(m) {
      var o = document.createElement('option');
      o.value = m; o.textContent = m;
      sel.appendChild(o);
    });
  }
}

function renderLaptopGradeCards() {
  var host = document.getElementById('lp-grade-cards');
  if (!host) return;
  if (!S.lpGrades || Object.keys(S.lpGrades).length === 0) S.lpGrades = defaultLaptopGrades();
  host.innerHTML = LAPTOP_GRADE_GROUPS.map(function(g, gi) { return `
    <div class="bg-white p-5 rounded-3xl border border-slate-100 shadow-sm">
      <div class="flex items-start gap-3 mb-4">
        <span class="w-9 h-9 rounded-xl bg-emerald-50 border border-khaki-200 flex items-center justify-center text-[#284139] shrink-0">
          <i class="fa-solid ${g.icon} text-sm"></i>
        </span>
        <div class="min-w-0">
          <h4 class="font-bold text-sm text-slate-900">${g.title}</h4>
          <p class="text-xs text-slate-400">${g.sub}</p>
        </div>
        <span class="ml-auto text-[10px] font-bold uppercase tracking-wider text-slate-400 whitespace-nowrap">${gi + 1} / ${LAPTOP_GRADE_GROUPS.length}</span>
      </div>
      <div class="grid sm:grid-cols-2 lg:grid-cols-1 gap-2.5">
        ${g.options.map(function(o) { return `
        <button type="button" onclick="setLaptopGrade('${g.key}','${o.v}')"
                data-lpgrade="${g.key}" data-val="${o.v}"
                aria-pressed="${S.lpGrades[g.key] === o.v}"
                class="grade-tile${S.lpGrades[g.key] === o.v ? ' on' : ''}">
          <span class="grade-tile-txt">
            <span class="grade-tile-label">${o.label}</span>
            <span class="grade-tile-desc">${o.desc}</span>
          </span>
          <span class="grade-dot"></span>
        </button>`; }).join('')}
      </div>
    </div>`; }).join('');
}

function setLaptopGrade(key, value) {
  S.lpGrades[key] = value;
  document.querySelectorAll('[data-lpgrade="' + key + '"]').forEach(function(el) {
    var on = el.dataset.val === value;
    el.classList.toggle('on', on);
    el.setAttribute('aria-pressed', String(on));
  });
  refreshLaptopEstimate();
}

function resetLaptopGrades() {
  S.lpGrades = defaultLaptopGrades();
  renderLaptopGradeCards();
  refreshLaptopEstimate();
  toast('Laptop grades reset to mint.');
}

function computeLaptopQuote() {
  var val = function(id, fb) { var el = document.getElementById(id); return (el && el.value) ? el.value : fb; };
  var brand    = val('lp-brand', 'dell');
  var model    = val('lp-model', 'Dell XPS 15 (2024, RTX 4070)');
  var buyYear  = parseInt(val('lp-buy-year', '2023'), 10);
  var buyMonth = parseInt(val('lp-buy-month', '8'), 10);
  var nowYear  = 2026, nowMonth = 8;
  var ageMonths = Math.max(1, (nowYear - buyYear) * 12 + (nowMonth - buyMonth));

  var msrp = LAPTOP_MSRP[model] || 75000;
  var monthlyDecay = msrp >= 150000 ? 0.0125 : (msrp >= 70000 ? 0.0140 : 0.0155);
  var ageDepreciationFactor = Math.max(0.08, Math.pow(1 - monthlyDecay, ageMonths));

  if (!S.lpGrades || Object.keys(S.lpGrades).length === 0) S.lpGrades = defaultLaptopGrades();

  var conditionMultiplier = 0;
  var tags = {}, deducts = [];
  LAPTOP_GRADE_GROUPS.forEach(function(g) {
    var opt = lpGradeOption(g);
    tags[g.key] = opt.label;
    conditionMultiplier += g.weight * opt.mult;
  });

  var pct  = Math.round(conditionMultiplier * 100);
  var band = LAPTOP_GRADE_BANDS.find(function(b) { return pct >= b.min; }) || LAPTOP_GRADE_BANDS[LAPTOP_GRADE_BANDS.length - 1];

  var finalPayout = Math.round(msrp * ageDepreciationFactor * conditionMultiplier);
  var mintPayout  = Math.round(msrp * ageDepreciationFactor);

  var vals = {}, mintVals = {};
  Object.keys(LAPTOP_COMPONENT_WEIGHTS).forEach(function(part) {
    mintVals[part] = Math.round(mintPayout * LAPTOP_COMPONENT_WEIGHTS[part]);
    vals[part]     = Math.round(finalPayout * LAPTOP_COMPONENT_WEIGHTS[part]);
  });
  var curSum = Object.values(vals).reduce(function(a, b) { return a + b; }, 0);
  if (vals.motherboard !== undefined) vals.motherboard += (finalPayout - curSum);
  var mintSum = Object.values(mintVals).reduce(function(a, b) { return a + b; }, 0);
  if (mintVals.motherboard !== undefined) mintVals.motherboard += (mintPayout - mintSum);

  var partMap = { display: 'display', chassis: 'chassis', battery: 'battery', keyboard: 'chassis', logic: 'motherboard' };
  LAPTOP_GRADE_GROUPS.forEach(function(g) {
    var opt = lpGradeOption(g);
    var part = partMap[g.key] || g.key;
    var mintV = mintVals[part] || 0;
    var v = vals[part] || 0;
    if (mintV > v) deducts.push({ title: g.title, label: opt.label, amount: mintV - v });
  });

  return { brand, model, ageMonths, buyYear, vals, mintVals, tags, deducts, band, pct,
           msrp, ageDepreciationFactor, conditionMultiplier,
           gross: finalPayout, net: finalPayout, mintGross: mintPayout, mintNet: mintPayout };
}

function setLpPartValue(key, text) {
  var el = document.getElementById('lp-ex-' + key);
  if (el) el.textContent = text;
  if (LaptopTeardown3D.ready) LaptopTeardown3D.setValue(key, text);
}

function refreshLaptopEstimate() {
  var q = computeLaptopQuote();
  var set = function(id, txt) { var el = document.getElementById(id); if (el) el.textContent = txt; };
  var rupees = function(n) { return '\u20b9' + n.toLocaleString('en-IN'); };

  set('lp-grade-value', rupees(q.net));
  set('lp-grade-value-sub', q.model + ' \u00b7 after 18% platform fee');
  set('lp-grade-age-chip', q.ageMonths + ' months old');
  set('lp-grade-score', q.pct);
  set('lp-grade-band', q.band.label);
  set('lp-grade-mint', rupees(q.mintNet));

  var ring = document.getElementById('lp-grade-ring');
  if (ring) {
    var c = 2 * Math.PI * 26;
    ring.style.strokeDasharray = (q.pct / 100 * c).toFixed(1) + ' ' + c.toFixed(1);
    ring.style.stroke = q.band.ring;
  }
  var bandEl = document.getElementById('lp-grade-band');
  if (bandEl) bandEl.style.color = q.band.ring;

  var rows = document.getElementById('lp-bom-rows');
  if (rows) {
    rows.innerHTML = LP_EXPLODE_PARTS.map(function(p) {
      var key = p[1], title = p[2], icon = p[3];
      var v = q.vals[key] || 0;
      var pct = q.gross ? Math.round((v / q.gross) * 100) : 0;
      return '<div class="p-2.5 rounded-xl bg-white/5 border border-white/10">' +
        '<div class="flex justify-between text-xs mb-1.5">' +
        '<span class="font-bold text-white flex items-center gap-1.5"><i class="fa-solid ' + icon + ' text-khaki-300"></i>' + title + '</span>' +
        '<span class="font-black text-khaki-300">' + rupees(v) + '</span></div>' +
        '<div class="w-full h-1.5 bg-white/10 rounded-full overflow-hidden">' +
        '<div class="h-full bg-khaki-300 rounded-full transition-all duration-500" style="width:' + pct + '%"></div></div>' +
        '<div class="flex justify-between text-[10px] text-slate-400 mt-1"><span>' + pct + '% of BOM</span></div></div>';
    }).join('');
  }

  var list = document.getElementById('lp-grade-deducts');
  if (list) {
    var seen = {};
    var unique = q.deducts.filter(function(d) { if (seen[d.title]) return false; seen[d.title] = 1; return true; });
    list.innerHTML = unique.length
      ? unique.map(function(d) { return '<div class="flex items-center justify-between gap-3 text-xs py-1"><span class="text-slate-300 truncate"><span class="font-bold text-white">' + d.title + '</span> \u00b7 ' + d.label + '</span><span class="font-black text-terra-300 whitespace-nowrap">\u2212' + rupees(d.amount) + '</span></div>'; }).join('')
      : '<p class="text-xs font-bold text-khaki-300 py-1">No deductions \u2014 graded as mint.</p>';
  }

  var condField = document.getElementById('lp-cond');
  if (condField) condField.value = q.band.cond;

  if (lpIsTornDown()) LP_EXPLODE_PARTS.forEach(function(p) { setLpPartValue(p[1], rupees(q.vals[p[1]] || 0)); });
  return q;
}

var lpIsTornDown = function() {
  if (LaptopTeardown3D.ready) return LaptopTeardown3D.exploded;
  var svg = document.getElementById('lp-explode');
  return !!svg && svg.classList.contains('exploded');
};

function runLaptopDisassembly() {
  if (S.lpTearingDown) return;
  var q = refreshLaptopEstimate();
  S.lpCurrentModel = q.model;
  S.lpTearingDown = true;

  var stage = document.getElementById('lp-disassembly-stage');
  if (stage) stage.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });

  var badge = document.getElementById('lp-dis-badge');
  if (badge) { badge.textContent = 'Separating hardware\u2026'; badge.className = 'text-xs font-bold px-2.5 py-1 rounded-full bg-amber-100 text-amber-800'; }

  var quotes = window.DB.get('quotes', []);
  var existing = quotes.findIndex(function(x) { return x.title === q.model; });
  if (existing >= 0) { quotes[existing].price = q.net; quotes[existing].condition = q.band.cond; }
  else { quotes.unshift({ id: 'q-' + Date.now(), title: q.model, condition: q.band.cond, price: q.net, status: 'Quote Locked', hub: 'Bhatpara Central' }); }
  window.DB.set('quotes', quotes);

  playLaptopExplosion(q, function() { S.lpTearingDown = false; applyLaptopTeardownResults(q); });
}

function playLaptopExplosion(q, onSettled) {
  var use3D = LaptopTeardown3D.ready;
  var svg   = document.getElementById('lp-explode');
  var hint  = document.getElementById('lp-explode-hint');
  var price = function(key) { return '\u20b9' + (q.vals[key] || 0).toLocaleString('en-IN'); };
  if (!use3D && !svg) { onSettled(); return; }

  if (prefersReducedMotion()) {
    LP_EXPLODE_PARTS.forEach(function(p) { setLpPartValue(p[1], price(p[1])); });
    if (use3D) LaptopTeardown3D.explode(); else svg.classList.add('exploded');
    if (hint) hint.textContent = 'Every part separated and valued at today\'s component spot rates.';
    onSettled(); return;
  }

  if (!use3D) svg.classList.remove('exploded');
  if (hint) hint.textContent = 'Releasing screws and lifting the lid assembly\u2026';

  requestAnimationFrame(function() {
    if (use3D) LaptopTeardown3D.explode(); else svg.classList.add('exploded');
    LP_EXPLODE_PARTS.forEach(function(p, i) {
      setTimeout(function() {
        var key = p[1], t0 = performance.now(), target = q.vals[key] || 0;
        var step = function(t) {
          var prog = Math.min((t - t0) / 620, 1);
          var eased = 1 - Math.pow(1 - prog, 3);
          setLpPartValue(key, '\u20b9' + Math.round(target * eased).toLocaleString('en-IN'));
          if (prog < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }, 380 + i * 100);
    });
  });

  setTimeout(function() {
    if (hint) hint.textContent = 'Every part separated and valued at today\'s component spot rates.';
    onSettled();
  }, (use3D ? LaptopTeardown3D.durationMs : 1700) + 120);
}

function applyLaptopTeardownResults(q) {
  var badge = document.getElementById('lp-dis-badge');
  if (badge) { badge.textContent = '\u2713 Hardware Disassembled'; badge.className = 'text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800'; }
  var ageLabel = document.getElementById('lp-bom-age-label');
  if (ageLabel) ageLabel.textContent = 'Quote locked \u00b7 Age ' + q.ageMonths + ' months (' + q.buyYear + ') \u00b7 Grade ' + q.band.label + ' ' + q.pct + '/100 \u00b7 Fee 18%';
  renderLaptopTrendChart(q.brand, q.conditionMultiplier, q.ageMonths, q.vals);
  toast('Teardown calculated for ' + q.model + ': \u20b9' + q.net.toLocaleString('en-IN'));
}

function renderLaptopTrendChart(brand, condMult, ageMonths, vals) {
  var canvas = document.getElementById('lp-trend-chart');
  if (!canvas) return;

  // If actual teardown vals are provided, use them as W1 (exact match with BOM panel)
  // Otherwise fall back to MSRP-derived estimate for the default/reset state
  var baseDisplay, baseMb, baseBat, baseSsd;
  if (vals && vals.display != null) {
    baseDisplay = vals.display;
    baseMb      = vals.motherboard;
    baseBat     = vals.battery;
    baseSsd     = vals.storage;
  } else {
    var brandMsrpMap = {
      apple_mac:  LAPTOP_MSRP['MacBook Air 15" M3 (2024)']              || 134900,
      dell:       LAPTOP_MSRP['Dell XPS 15 (2024, RTX 4070)']           || 189990,
      hp:         LAPTOP_MSRP['HP Spectre x360 14" (2024)']             || 189990,
      lenovo:     LAPTOP_MSRP['Lenovo ThinkPad X1 Carbon Gen 12 (2024)']|| 189990,
      asus:       LAPTOP_MSRP['ASUS ZenBook 14 OLED (2024)']            || 79990,
      acer:       LAPTOP_MSRP['Acer Swift X 14 (RTX 4070, 2024)']       || 129990,
      microsoft:  LAPTOP_MSRP['Surface Laptop 7 15" (2024)']            || 189990,
      msi:        LAPTOP_MSRP['MSI Prestige 14 AI+ (2024)']             || 149990
    };
    var msrp = brandMsrpMap[brand] || 134900;
    var cm   = condMult || 0.65;
    baseDisplay = Math.round(msrp * LAPTOP_COMPONENT_WEIGHTS.display     * cm);
    baseMb      = Math.round(msrp * LAPTOP_COMPONENT_WEIGHTS.motherboard * cm);
    baseBat     = Math.round(msrp * LAPTOP_COMPONENT_WEIGHTS.battery     * cm);
    baseSsd     = Math.round(msrp * LAPTOP_COMPONENT_WEIGHTS.storage     * cm);
  }

  var labels = ['W1 May','W2 May','W3 May','W4 May','W1 Jun','W2 Jun','W3 Jun','W4 Jun','W1 Jul','W2 Jul','W3 Jul','W4 Jul'];

  // Weekly curve anchored to W1 = actual part price, gentle weekly depreciation + volatility
  var simulateCurve = function(w1, volatility) {
    return [
      w1,
      Math.round(w1 * 1.00 + Math.sin(1) * volatility),
      Math.round(w1 * 0.98),
      Math.round(w1 * 0.99 + Math.cos(2) * volatility),
      Math.round(w1 * 0.97),
      Math.round(w1 * 0.95),
      Math.round(w1 * 0.94 - volatility),
      Math.round(w1 * 0.92),
      Math.round(w1 * 0.93 + volatility * 0.5),
      Math.round(w1 * 0.90),
      Math.round(w1 * 0.88),
      Math.round(w1 * 0.86)
    ];
  };

  // Gradient fill factory — same as smartphone chart
  var gradFill = function(hex) {
    return function(ctx) {
      var chart = ctx.chart;
      var c = chart.ctx, chartArea = chart.chartArea;
      if (!chartArea) return hex + '14';
      var g = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
      g.addColorStop(0, hex + '2e');
      g.addColorStop(1, hex + '00');
      return g;
    };
  };

  var mkSeries = function(label, data, hex, pointStyle) {
    return {
      label: label, data: data,
      borderColor: hex,
      backgroundColor: gradFill(hex),
      pointBackgroundColor: hex,
      pointBorderColor: '#ffffff',
      pointBorderWidth: 1.5,
      pointStyle: pointStyle,
      fill: true,
      tension: 0.35,
      borderWidth: 2,
      pointRadius: 3,
      pointHoverRadius: 6,
      pointHitRadius: 14
    };
  };

  var ds = [
    mkSeries('Display Panel', simulateCurve(baseDisplay, baseDisplay * 0.03), '#284139', 'circle'),
    mkSeries('Motherboard',   simulateCurve(baseMb,      baseMb      * 0.03), '#F8D794', 'rectRot'),
    mkSeries('Battery Pack',  simulateCurve(baseBat,     baseBat     * 0.02), '#809076', 'triangle'),
    mkSeries('SSD Storage',   simulateCurve(baseSsd,     baseSsd     * 0.02), '#B86830', 'rect')
  ];

  if (S.lpChartInst) S.lpChartInst.destroy();
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  S.lpChartInst = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: { labels: labels, datasets: ds },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      animation: reduceMotion ? false : {
        duration: 900,
        easing: 'easeOutQuart',
        delay: function(c) {
          return (c.type === 'data' && c.mode === 'default') ? c.dataIndex * 40 + c.datasetIndex * 140 : 0;
        }
      },
      transitions: { active: { animation: { duration: 180 } } },
      plugins: {
        legend: {
          position: 'top',
          labels: { usePointStyle: true, boxWidth: 8, boxHeight: 8, font: { size: 11, weight: 'bold' }, color: '#414841' }
        },
        tooltip: {
          backgroundColor: '#111A19',
          titleColor: '#F8F6F0',
          bodyColor: '#DEDDD1',
          padding: 12,
          cornerRadius: 10,
          boxPadding: 4,
          usePointStyle: true,
          callbacks: {
            label: function(ctx) {
              return ' ' + ctx.dataset.label + ': \u20b9' + ctx.parsed.y.toLocaleString('en-IN');
            }
          }
        }
      },
      scales: {
        y: { grid: { color: '#EFEDE4' }, border: { display: false }, ticks: { color: '#6E756C', callback: function(v) { return '\u20b9' + (v / 1000).toFixed(1) + 'k'; } } },
        x: { grid: { display: false }, border: { display: false }, ticks: { color: '#6E756C', font: { size: 10 } } }
      }
    }
  });
}


function filterLaptopChart(idx) {
  document.querySelectorAll('#laptop-sell-section .brand-pill').forEach(function(b) { b.classList.remove('active'); });
  if (!S.lpChartInst) return;
  if (idx === 'all') S.lpChartInst.data.datasets.forEach(function(d) { d.hidden = false; });
  else S.lpChartInst.data.datasets.forEach(function(d, i) { d.hidden = i !== idx; });
  S.lpChartInst.update();
}

function resetLaptopToDefault() {
  var svg = document.getElementById('lp-explode');
  if (svg) svg.classList.remove('exploded');
  if (LaptopTeardown3D.ready) LaptopTeardown3D.assemble();
  var hint = document.getElementById('lp-explode-hint');
  if (hint) hint.textContent = 'Grade the components, then run the teardown to separate and price every part.';
  var badge = document.getElementById('lp-dis-badge');
  if (badge) { badge.textContent = 'Ready to Analyze'; badge.className = 'text-xs font-bold px-2.5 py-1 rounded-full bg-slate-100 text-slate-600'; }
  LP_EXPLODE_PARTS.forEach(function(p) { setLpPartValue(p[1], '\u20b90'); });
  var lbl = document.getElementById('lp-bom-age-label');
  if (lbl) lbl.textContent = 'Click "Check & Disassemble Laptop" to calculate';
  S.lpTearingDown = false;
  S.lpGrades = defaultLaptopGrades();
  renderLaptopGradeCards();
  refreshLaptopEstimate();
  renderLaptopTrendChart('dell', 0.60, 36);
}

/* ─────────────────────────────────────────────────────────────────────────
   LAPTOP TEARDOWN 3D — WebGL exploded view (Three.js)
   ─────────────────────────────────────────────────────────────────────────
   Procedural laptop: lid (display), base chassis, motherboard,
   battery pack, SSD strip, RAM sticks. Parts separate vertically on demand.
   ───────────────────────────────────────────────────────────────────────── */
var LaptopTeardown3D = (function () {
  var EXPLODE_MS = 1600;

  var LP_LABEL_ACCENT = {
    display:     '#2F7C93',
    motherboard: '#3A5EA8',
    battery:     '#555C55',
    storage:     '#A87423',
    ram:         '#284139',
    chassis:     '#8A6A44'
  };

  var LP_LABEL_TEXT = {
    display:     'Display',
    motherboard: 'Motherboard',
    battery:     'Battery',
    storage:     'SSD Storage',
    ram:         'RAM',
    chassis:     'Chassis'
  };

  var M = {
    lid:       { color: 0x1E2B25, metalness: 0.88, roughness: 0.25 },
    screen:    { color: 0x050C0E, metalness: 0.10, roughness: 0.12 },
    screenOn:  { color: 0x0B2026, metalness: 0.05, roughness: 0.20, emissive: 0x0A2830, emissiveIntensity: 0.35 },
    deck:      { color: 0x1B2620, metalness: 0.82, roughness: 0.30 },
    keys:      { color: 0x111614, metalness: 0.15, roughness: 0.70 },
    trackpad:  { color: 0x22302A, metalness: 0.70, roughness: 0.22 },
    board:     { color: 0x18376E, metalness: 0.25, roughness: 0.55 },
    chip:      { color: 0x0D1218, metalness: 0.55, roughness: 0.32 },
    ihs:       { color: 0xD0D8DC, metalness: 0.95, roughness: 0.20 },
    gold:      { color: 0xDEB048, metalness: 0.98, roughness: 0.16 },
    cell:      { color: 0x252C32, metalness: 0.25, roughness: 0.60 },
    cellStrip: { color: 0xE8BA5A, metalness: 0.35, roughness: 0.45 },
    nand:      { color: 0x101614, metalness: 0.30, roughness: 0.45 },
    ram:       { color: 0x163424, metalness: 0.30, roughness: 0.50 },
    chassis:   { color: 0x1A2520, metalness: 0.88, roughness: 0.30 },
    copper:    { color: 0xCA6D28, metalness: 0.95, roughness: 0.22 },
    rubber:    { color: 0x0A0F0D, metalness: 0.00, roughness: 0.90 }
  };

  var renderer, scene, camera, root, raf = null;
  var parts = [];
  var lidPivot = null, deckGroup = null;
  var labelHost, canvas, host;
  var _ready = false;
  var progress = 0, from = 0, to = 0, tweenStart = 0, tweening = false;
  var drag = { on: false, x: 0, y: 0, az: 0, el: 0 };
  var idle = 0;

  var clamp = function(v, a, b) { return Math.max(a, Math.min(b, v)); };
  var lerp  = function(a, b, t) { return a + (b - a) * t; };
  var easeOut = function(p) { return 1 - Math.pow(1 - clamp(p, 0, 1), 3); };
  var mkMat = function(spec) { return new THREE.MeshStandardMaterial(spec); };

  function makeBox(w, h, d, spec) {
    return new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mkMat(spec));
  }

  function makeSlab(w, h, d, r, spec) {
    var s = new THREE.Shape();
    var x = -w / 2, z = -d / 2;
    s.moveTo(x, z + r);
    s.lineTo(x, z + d - r); s.quadraticCurveTo(x, z + d, x + r, z + d);
    s.lineTo(x + w - r, z + d); s.quadraticCurveTo(x + w, z + d, x + w, z + d - r);
    s.lineTo(x + w, z + r); s.quadraticCurveTo(x + w, z, x + w - r, z);
    s.lineTo(x + r, z); s.quadraticCurveTo(x, z, x, z + r);
    var bevel = Math.min(0.04, h * 0.18);
    var g = new THREE.ExtrudeGeometry(s, {
      depth: h - bevel * 2, bevelEnabled: true,
      bevelSize: bevel, bevelThickness: bevel,
      bevelSegments: 2, curveSegments: 8
    });
    g.rotateX(Math.PI / 2);
    g.translate(0, h / 2, 0);
    g.computeVertexNormals();
    return new THREE.Mesh(g, mkMat(spec));
  }

  function buildChassis() {
    var g = new THREE.Group();
    // Bottom chassis shell
    var base = makeSlab(22, 0.65, 15, 1.0, M.chassis);
    g.add(base);
    // 4 rubber feet on underside
    [[-9, 6], [9, 6], [-9, -6], [9, -6]].forEach(function(pos) {
      var foot = makeBox(1.2, 0.15, 0.8, M.rubber);
      foot.position.set(pos[0], -0.08, pos[1]);
      g.add(foot);
    });
    // Side USB-C & HDMI ports
    [-1, 1].forEach(function(side) {
      var port1 = makeBox(0.12, 0.22, 0.8, M.gold);
      port1.position.set(side * 11.02, 0.35, -2.0);
      var port2 = makeBox(0.12, 0.22, 0.8, M.gold);
      port2.position.set(side * 11.02, 0.35, -3.5);
      g.add(port1); g.add(port2);
    });
    return g;
  }

  function buildBattery() {
    var g = new THREE.Group();
    // Dual Li-Poly pouch cells in front half
    [-4.6, 4.6].forEach(function(x) {
      var cell = makeSlab(8.4, 0.50, 6.2, 0.4, M.cell);
      cell.position.set(x, 0, 3.2);
      g.add(cell);
    });
    // Gold regulatory & capacity strip
    var strip = makeBox(17.2, 0.04, 1.0, M.cellStrip);
    strip.position.set(0, 0.52, 3.2);
    g.add(strip);
    // Battery interface connector
    var conn = makeBox(3.0, 0.18, 0.9, M.chip);
    conn.position.set(0, 0.35, 0.0);
    g.add(conn);
    return g;
  }

  function buildSSD() {
    var g = new THREE.Group();
    var pcb = makeBox(8.6, 0.22, 2.4, M.nand);
    pcb.position.set(-5.0, 0, -1.2);
    g.add(pcb);
    // NAND flash packages
    [-6.2, -4.2].forEach(function(x) {
      var chip = makeBox(1.8, 0.15, 1.8, M.chip);
      chip.position.set(x, 0.16, -1.2);
      g.add(chip);
    });
    // Controller IC
    var ctrl = makeBox(1.5, 0.14, 1.5, M.ihs);
    ctrl.position.set(-2.2, 0.15, -1.2);
    g.add(ctrl);
    // Gold edge contacts
    var edge = makeBox(1.0, 0.08, 2.0, M.gold);
    edge.position.set(-0.6, 0.05, -1.2);
    g.add(edge);
    return g;
  }

  function buildRAM() {
    var g = new THREE.Group();
    [-0.5, 0.5].forEach(function(offsetZ) {
      var stick = makeBox(8.0, 0.18, 1.6, M.ram);
      stick.position.set(5.0, 0.1 * offsetZ, -1.2 + offsetZ * 1.8);
      g.add(stick);
      for (var j = -3; j <= 3; j += 2) {
        var ic = makeBox(1.2, 0.12, 1.1, M.chip);
        ic.position.set(5.0 + j * 0.9, 0.12 + 0.1 * offsetZ, -1.2 + offsetZ * 1.8);
        g.add(ic);
      }
    });
    return g;
  }

  function buildMotherboard() {
    var g = new THREE.Group();
    // Mainboard PCB in rear half
    var pcb = makeSlab(20, 0.30, 7.6, 0.6, M.board);
    pcb.position.set(0, 0, -3.2);
    g.add(pcb);
    // CPU with silver Integrated Heat Spreader (IHS)
    var cpu = makeBox(4.2, 0.26, 4.2, M.ihs);
    cpu.position.set(-4.0, 0.22, -3.2);
    g.add(cpu);
    // Dedicated GPU die
    var gpu = makeBox(3.8, 0.22, 3.8, M.chip);
    gpu.position.set(4.0, 0.20, -3.2);
    g.add(gpu);
    // Copper cooling heatpipes
    var pipe = makeBox(17.0, 0.16, 0.55, M.copper);
    pipe.position.set(0, 0.36, -3.2);
    g.add(pipe);
    var pipe2 = makeBox(15.0, 0.16, 0.45, M.copper);
    pipe2.position.set(0, 0.36, -4.0);
    g.add(pipe2);
    // Silver shield cans & chips
    [[-8, -2.2], [-8, -4.4], [8, -2.2], [8, -4.4]].forEach(function(pt) {
      var can = makeBox(1.8, 0.22, 1.6, M.ihs);
      can.position.set(pt[0], 0.18, pt[1]);
      g.add(can);
    });
    return g;
  }

  function buildKeyboardDeck() {
    var g = new THREE.Group();
    // Top case slab
    var deck = makeSlab(21.6, 0.38, 14.6, 0.9, M.deck);
    g.add(deck);
    // Glass trackpad in front
    var tp = makeBox(7.2, 0.06, 4.8, M.trackpad);
    tp.position.set(0, 0.22, 4.2);
    g.add(tp);
    // Recessed keyboard well
    var well = makeBox(17.8, 0.05, 7.2, { color: 0x111614, metalness: 0.2, roughness: 0.8 });
    well.position.set(0, 0.20, -2.4);
    g.add(well);
    // Chiclet key rows
    for (var r = 0; r < 5; r++) {
      var kRow = makeBox(17.2, 0.12, 1.05, M.keys);
      kRow.position.set(0, 0.26, -5.0 + r * 1.35);
      g.add(kRow);
    }
    // Spacebar
    var sb = makeBox(7.6, 0.12, 1.05, M.keys);
    sb.position.set(0, 0.26, 1.7);
    g.add(sb);
    // Speaker grilles
    [-9.6, 9.6].forEach(function(gx) {
      for (var i = -4; i <= 4; i++) {
        var slot = makeBox(0.12, 0.06, 0.5, { color: 0x0E1411, roughness: 0.9 });
        slot.position.set(gx, 0.22, -2.2 + i * 0.7);
        g.add(slot);
      }
    });
    return g;
  }

  function buildDisplayLid() {
    var g = new THREE.Group();
    // Outer lid back shell (back = top face, +Y, faces away from viewer when open)
    var lidShell = makeSlab(22, 0.45, 14.8, 1.0, M.lid);
    lidShell.position.set(0, 0.22, 7.4);
    g.add(lidShell);
    // Metallic emblem logo on the back (top face)
    var logo = makeBox(1.6, 0.04, 1.6, M.gold);
    logo.position.set(0, 0.48, 7.4);
    g.add(logo);
    // Inner screen bezel (on BOTTOM face, -Y, faces viewer when lid opens upward)
    var bezel = makeBox(21.4, 0.06, 14.2, M.lid);
    bezel.position.set(0, -0.02, 7.4);
    g.add(bezel);
    // Glossy OLED display panel (on BOTTOM face, faces viewer when open)
    var screen = makeBox(20.4, 0.08, 13.2, M.screenOn);
    screen.position.set(0, -0.08, 7.4);
    g.add(screen);
    // HD Webcam dot at top-center of screen bezel
    var cam = makeBox(0.35, 0.08, 0.35, { color: 0x1E2428, metalness: 0.3, roughness: 0.5 });
    cam.position.set(0, -0.08, 14.1);
    g.add(cam);
    return g;
  }

  function makeLabel(key) {
    var el = document.createElement('div');
    el.className = 'td-label';
    el.style.setProperty('--td-accent', LP_LABEL_ACCENT[key] || '#284139');
    el.innerHTML = '<span class="td-dot"></span><span class="td-stem"></span><span class="td-txt">' +
      '<span class="td-name">' + (LP_LABEL_TEXT[key] || key) + '</span>' +
      '<span class="td-val" data-lppart3d="' + key + '">₹0</span></span>';
    labelHost.appendChild(el);
    return el;
  }

  function buildScene() {
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xFFFFFF);
    root = new THREE.Group();
    scene.add(root);
    // Scale root so the entire exploded laptop and all badges fit comfortably inside the frame
    root.scale.set(0.80, 0.80, 0.80);

    // Warm, crisp lightbox illumination
    scene.add(new THREE.HemisphereLight(0xFFFBF2, 0xEAE7DF, 0.65));
    var key = new THREE.DirectionalLight(0xFFFAF0, 0.95);
    key.position.set(14, 20, 16);
    scene.add(key);
    var fill = new THREE.DirectionalLight(0x94B8D2, 0.35);
    fill.position.set(-16, 10, 10);
    scene.add(fill);
    var rim = new THREE.PointLight(0xF8D794, 0.45, 120);
    rim.position.set(-10, 16, -14);
    scene.add(rim);

    // 5 base-stack parts (bottom to top): Chassis, Battery, Storage, RAM, Motherboard
    var stackDefs = [
      { key: 'chassis',     build: buildChassis,     seatY: 0.00, apartY: -3.8, anchorZ:  0.0 },
      { key: 'battery',     build: buildBattery,     seatY: 0.25, apartY: -1.4, anchorZ:  3.0 },
      { key: 'storage',     build: buildSSD,         seatY: 0.35, apartY:  0.8, anchorZ: -1.2 },
      { key: 'ram',         build: buildRAM,         seatY: 0.40, apartY:  2.8, anchorZ: -1.2 },
      { key: 'motherboard', build: buildMotherboard, seatY: 0.30, apartY:  5.0, anchorZ: -3.0 }
    ];

    parts = stackDefs.map(function(def) {
      var group = def.build();
      group.position.y = def.seatY;
      root.add(group);
      var anchor = new THREE.Object3D();
      anchor.position.set(12.2, 0.3, def.anchorZ);
      group.add(anchor);
      return {
        group: group, key: def.key,
        seatY: def.seatY, apartY: def.apartY,
        isDisplay: false, anchor: anchor, label: null
      };
    });

    // Keyboard deck (visual layer between motherboard and display)
    deckGroup = buildKeyboardDeck();
    deckGroup.position.y = 0.55;
    root.add(deckGroup);

    // 6. Display Assembly — mounted on hinge pivot at rear edge (Z = -7.4)
    lidPivot = new THREE.Group();
    lidPivot.position.set(0, 0.55, -7.4);
    root.add(lidPivot);

    var lidMesh = buildDisplayLid();
    lidPivot.add(lidMesh);

    // Open laptop angle: ~113° open — lid goes up, screen (bottom face) faces viewer
    lidPivot.rotation.x = -1.98;

    var displayAnchor = new THREE.Object3D();
    displayAnchor.position.set(12.2, 0.5, 7.0);
    lidMesh.add(displayAnchor);

    parts.push({
      group: lidMesh, key: 'display',
      seatY: 0.55, apartY: 10.0,
      isDisplay: true, pivot: lidPivot,
      anchor: displayAnchor, label: null
    });

    // Build HTML badge cards
    labelHost = document.getElementById('lp-teardown-labels');
    if (labelHost) {
      labelHost.innerHTML = '';
      parts.forEach(function(p) {
        p.label = makeLabel(p.key);
      });
    }
  }

  function resize() {
    if (!renderer || !canvas || !host) return;
    var w = host.clientWidth || 360;
    var h = host.clientHeight || 420;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    var isMobile = w < 600;
    camera.fov = isMobile ? 35 : 30;
    camera.updateProjectionMatrix();
  }

  function placeCamera(t) {
    var w = host ? host.clientWidth : 360;
    var isMobile = w < 600;
    var r  = lerp(isMobile ? 58 : 50, isMobile ? 74 : 64, t);
    var az = lerp(0.35, 0.42, t) + drag.az + Math.sin(idle) * 0.05;
    var el = clamp(lerp(0.44, 0.50, t) + drag.el, 0.08, Math.PI / 2 - 0.08);

    camera.position.set(
      r * Math.sin(az) * Math.cos(el),
      r * Math.sin(el),
      r * Math.cos(az) * Math.cos(el)
    );

    // Shift lookAt.x to the right as it explodes, smoothly moving the 3D model
    // left to give the right-side callout badges generous space!
    var lookX = lerp(isMobile ? 0.8 : 0.0, isMobile ? 3.6 : 2.4, t);
    var lookY = lerp(3.2, 4.2, t);
    camera.lookAt(lookX, lookY, 0);
  }

  function updateParts(t) {
    parts.forEach(function(p) {
      if (p.isDisplay && p.pivot) {
        // Display lifts vertically and tilts slightly so the face stays in view
        p.pivot.position.y = lerp(0.55, p.apartY, t);
        p.pivot.position.z = lerp(-7.4, -8.2, t);
        p.pivot.rotation.x = lerp(-1.98, -1.86, t);
      } else {
        p.group.position.y = lerp(p.seatY, p.apartY, t);
      }
    });
    if (deckGroup) {
      deckGroup.position.y = lerp(0.55, 7.2, t);
    }
  }

  function placeLabels(t) {
    if (!labelHost || !camera || !host) return;
    var w = host.clientWidth, h = host.clientHeight;
    var isMobile = w < 600;

    parts.forEach(function(p) {
      if (!p.label) return;
      if (t < 0.25) {
        p.label.style.opacity = '0';
        return;
      }
      var v = new THREE.Vector3();
      p.anchor.getWorldPosition(v);
      v.project(camera);

      var sx = (v.x * 0.5 + 0.5) * w;
      var sy = (-v.y * 0.5 + 0.5) * h;

      // Mobile optimization: clamp right edge so chips never overflow screen
      if (isMobile) {
        sx = Math.min(sx, w - 105);
      } else {
        sx = Math.min(sx, w - 125);
      }

      // Keep labels safely within vertical canvas bounds
      sy = Math.max(22, Math.min(h - 22, sy));

      var vis = v.z < 1 && sx > 10 && sx < w && sy > 5 && sy < h - 5;
      p.label.style.opacity = vis ? String(clamp((t - 0.25) / 0.35, 0, 1)) : '0';
      p.label.style.transform = 'translate(' + sx.toFixed(1) + 'px,' + sy.toFixed(1) + 'px) translate(0, -50%)';
    });
  }

  function apply(t) {
    updateParts(easeOut(t));
    placeCamera(easeOut(t));
    placeLabels(t);
  }

  function setValue(key, text) {
    if (!labelHost) return;
    var el = labelHost.querySelector('[data-lppart3d="' + key + '"]');
    if (el) el.textContent = text;
  }

  function loop(ts) {
    raf = requestAnimationFrame(loop);
    if (tweening) {
      var elapsed = (ts - tweenStart) / EXPLODE_MS;
      progress = from + (to - from) * clamp(elapsed, 0, 1);
      if (elapsed >= 1) { progress = to; tweening = false; }
    }
    if (!drag.on) idle += 0.002;
    apply(progress);
    renderer.render(scene, camera);
  }

  function init(hostEl) {
    if (!window.THREE) return false;
    host = hostEl;
    canvas = document.getElementById('lp-teardown-canvas');
    if (!canvas) return false;

    try {
      renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      if (THREE.sRGBEncoding !== undefined) renderer.outputEncoding = THREE.sRGBEncoding;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.0;
    } catch (e) { return false; }

    camera = new THREE.PerspectiveCamera(34, 1, 0.1, 300);
    buildScene();
    resize();

    if (window.ResizeObserver) {
      new ResizeObserver(function() { resize(); }).observe(host);
    } else {
      window.addEventListener('resize', resize);
    }

    // Smooth drag orbit controls
    canvas.addEventListener('mousedown', function(e) {
      drag.on = true; drag.x = e.clientX; drag.y = e.clientY;
    }, { passive: true });
    window.addEventListener('mousemove', function(e) {
      if (!drag.on) return;
      drag.az += (e.clientX - drag.x) * 0.007;
      drag.el = clamp(drag.el - (e.clientY - drag.y) * 0.007, -0.4, 0.5);
      drag.x = e.clientX; drag.y = e.clientY;
    }, { passive: true });
    window.addEventListener('mouseup', function() { drag.on = false; }, { passive: true });

    // Touch interaction optimized for mobile
    canvas.addEventListener('touchstart', function(e) {
      if (e.touches.length === 1) {
        drag.on = true;
        drag.x = e.touches[0].clientX;
        drag.y = e.touches[0].clientY;
      }
    }, { passive: true });
    canvas.addEventListener('touchmove', function(e) {
      if (!drag.on || e.touches.length !== 1) return;
      drag.az += (e.touches[0].clientX - drag.x) * 0.007;
      drag.el = clamp(drag.el - (e.touches[0].clientY - drag.y) * 0.007, -0.4, 0.5);
      drag.x = e.touches[0].clientX;
      drag.y = e.touches[0].clientY;
    }, { passive: true });
    canvas.addEventListener('touchend', function() { drag.on = false; }, { passive: true });

    apply(0);
    raf = requestAnimationFrame(loop);
    _ready = true;
    return true;
  }

  function explode()  { from = progress; to = 1; tweenStart = performance.now(); tweening = true; }
  function assemble() { from = progress; to = 0; tweenStart = performance.now(); tweening = true; }
  function destroy()  {
    if (raf) cancelAnimationFrame(raf); raf = null;
    if (renderer) { renderer.dispose(); renderer = null; }
    _ready = false; parts = []; lidPivot = null; deckGroup = null;
  }

  return {
    get ready()    { return _ready; },
    get exploded() { return progress > 0.5; },
    get durationMs() { return EXPLODE_MS; },
    init: init, explode: explode, assemble: assemble, destroy: destroy, setValue: setValue
  };
})();


function initLaptopTeardown3D() {
  if (!window.THREE) return;
  var hostEl = document.getElementById('lp-disassembly-stage');
  if (!hostEl) return;
  var tdDiv = document.getElementById('lp-teardown-3d');
  if (!tdDiv) return;
  var ok = LaptopTeardown3D.init(hostEl);
  if (ok) {
    tdDiv.classList.remove('hidden');
    var svgShell = document.getElementById('lp-svg-shell');
    if (svgShell) svgShell.classList.add('hidden');
    hostEl.classList.remove('viewport-3d');
    hostEl.classList.add('stage-light');
  }
}


/* ── 7. Vision scan (mock computer-vision estimator) ───────────────────── */

function triggerComputerVisionScan() {
  openModal('vision-modal');
  document.getElementById('vision-status-txt').textContent = 'Scanning smartphone image with AI Computer Vision...';
  setTimeout(() => {
    document.getElementById('vision-status-txt').textContent = 'Pattern Matched: iPhone 13 (128GB) Midnight';
  }, 1200);
}

function applyVisionResult() {
  closeModal('vision-modal');
  document.getElementById('store-search-inp').value = 'iPhone 13';
  applyStoreSearch();
  toast('AI Vision filter applied: iPhone 13');
}


/* ── 8. Storefront: filters, PDP, cart & checkout ──────────────────────── */

function applyStoreSearch() {
  const query = (document.getElementById('store-search-inp').value || '').toLowerCase();
  const seriesSort = document.getElementById('store-series-sort').value;
  renderShop(currentStoreType, currentStoreBrand, query, seriesSort);
}

let currentStoreType = 'dev';
let currentStoreBrand = 'all';

function storeTab(t) {
  currentStoreType = t;
  document.getElementById('st-tab-dev').className = 'px-5 py-2.5 rounded-xl font-bold text-xs ' + (t === 'dev' ? 'bg-[#284139] text-white shadow-sm' : 'text-slate-600 hover:text-slate-900');
  document.getElementById('st-tab-parts').className = 'px-5 py-2.5 rounded-xl font-bold text-xs ' + (t === 'parts' ? 'bg-[#284139] text-white shadow-sm' : 'text-slate-600 hover:text-slate-900');
  renderShop(t, currentStoreBrand);
}

function setShopBrand(b) {
  currentStoreBrand = b;
  document.querySelectorAll('[data-sb]').forEach(el => el.classList.toggle('active', el.dataset.sb === b));
  renderShop(currentStoreType, b);
}

function renderShop(type, brand, query = '', seriesSort = 'all') {
  let items = STORE_ITEMS.filter(i => i.type === type);
  if (brand !== 'all') items = items.filter(i => i.brand === brand);
  if (seriesSort !== 'all') items = items.filter(i => i.series === seriesSort);
  if (query.trim()) items = items.filter(i => i.title.toLowerCase().includes(query) || i.sub.toLowerCase().includes(query));

  const grid = document.getElementById('shop-grid');
  if (!items.length) {
    grid.innerHTML = '<div class="col-span-full p-12 text-center bg-white rounded-3xl border border-slate-100 text-slate-400 font-bold">No devices found matching your filter</div>';
    return;
  }

  grid.innerHTML = items.map(p => `
    <div class="prod-card bg-white rounded-3xl border border-slate-100 shadow-sm overflow-hidden flex flex-col justify-between">
      <div class="p-6 bg-slate-50 flex items-center justify-center h-36 relative">
        <i class="${p.icon} text-5xl text-[#284139]"></i>
        <span class="absolute top-2.5 left-2.5 text-[9px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
          <i class="fa-solid fa-shield-halved mr-1"></i>1-Yr Warranty
        </span>
        <span class="absolute top-2.5 right-2.5 text-[9px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 uppercase">
          ${p.series}
        </span>
      </div>
      <div class="p-4 flex-1 flex flex-col justify-between gap-3">
        <div>
          <h4 class="font-bold text-sm text-slate-900 line-clamp-1">${p.title}</h4>
          <p class="text-[11px] text-slate-400 mt-0.5">${p.sub}</p>
        </div>
        <div>
          <div class="flex items-baseline gap-2 mb-2.5">
            <span class="text-lg font-black text-[#284139]">₹${p.price.toLocaleString('en-IN')}</span>
            <span class="text-xs text-slate-400 line-through">₹${p.orig.toLocaleString('en-IN')}</span>
          </div>
          <div class="flex gap-2">
            <button onclick="addToCart(${p.id})" class="flex-1 py-2 rounded-xl bg-[#284139] hover:bg-[#1E3129] text-white font-bold text-xs transition-colors flex items-center justify-center gap-1">
              <i class="fa-solid fa-cart-plus"></i> Add
            </button>
            <button onclick="openPDP(${p.id})" class="px-3 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 font-semibold text-xs">
              View
            </button>
          </div>
        </div>
      </div>
    </div>
  `).join('');
}

/* The cart lives in S.cartItems as one entry per unit. The panel groups those
   by device so three of the same handset read as a line with a quantity rather
   than three identical rows; totals and the badge stay driven by the flat array
   so checkout, which writes one order per unit, needs no separate accounting. */
function renderCart() {
  const box = document.getElementById('cart-items');
  if (!box) return;

  if (!S.cartItems.length) {
    box.innerHTML = '<p class="text-xs text-slate-400 text-center py-8">Your cart is empty.</p>';
    return;
  }

  box.innerHTML = cartLines().map(l => `
    <div class="flex items-center gap-3 p-3 rounded-xl border border-slate-100 bg-slate-50/70">
      <div class="w-11 h-11 rounded-xl bg-white border border-slate-100 flex items-center justify-center flex-shrink-0">
        <i class="${l.item.icon} text-lg text-[#284139]"></i>
      </div>
      <div class="min-w-0 flex-1">
        <p class="text-xs font-bold text-slate-900 truncate">${l.item.title}</p>
        <p class="text-[10px] text-slate-400 truncate">${l.item.sub}</p>
        <p class="text-[10px] font-bold text-emerald-700 mt-0.5"><i class="fa-solid fa-shield-halved mr-1"></i>1-Yr Warranty</p>
      </div>
      <div class="text-right flex-shrink-0">
        <p class="text-xs font-black text-[#284139]">₹${(l.item.price * l.qty).toLocaleString('en-IN')}</p>
        <div class="flex items-center gap-1.5 justify-end mt-1">
          <button onclick="removeFromCart(${l.item.id})" aria-label="Remove one ${l.item.title}"
                  class="w-5 h-5 rounded-md border border-slate-200 bg-white text-slate-500 hover:text-[#A85B28] hover:border-[#A85B28] text-[10px] leading-none flex items-center justify-center transition-colors">&minus;</button>
          <span class="text-[11px] font-bold text-slate-700 w-4 text-center">${l.qty}</span>
          <button onclick="addToCart(${l.item.id}, true)" aria-label="Add another ${l.item.title}"
                  class="w-5 h-5 rounded-md border border-slate-200 bg-white text-slate-500 hover:text-[#284139] hover:border-[#284139] text-[10px] leading-none flex items-center justify-center transition-colors">+</button>
        </div>
      </div>
    </div>
  `).join('');
}

function updateCartUI(pop) {
  const badge = document.getElementById('cart-badge');
  badge.textContent = S.cartItems.length;
  if (pop) {
    badge.classList.remove('badge-pop');
    void badge.offsetWidth;
    badge.classList.add('badge-pop');
  }
  document.getElementById('cart-count-label').textContent = `(${S.cartItems.length} item${S.cartItems.length === 1 ? '' : 's'})`;

  // The pledge is a flat ₹5 on an order, so an empty cart owes nothing.
  const sub = S.cartItems.reduce((a, b) => a + b.price, 0);
  const pledge = S.cartItems.length ? 5 : 0;
  document.getElementById('cart-sub').textContent = '₹' + sub.toLocaleString('en-IN');
  document.getElementById('cart-total').textContent = '₹' + (sub + pledge).toLocaleString('en-IN');
  renderCart();
}

// ─── FIREBASE CLOUD DATABASE CART PERSISTENCE ───
window._pendingCartSync = false;

function getActiveUID() {
  if (window.currentUserUID) return window.currentUserUID;
  if (window.FirebaseAuth && window.FirebaseAuth.auth && window.FirebaseAuth.auth.currentUser) {
    return window.FirebaseAuth.auth.currentUser.uid;
  }
  let localUid = localStorage.getItem('resell_firebase_uid');
  if (!localUid) {
    localUid = 'user_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
    localStorage.setItem('resell_firebase_uid', localUid);
  }
  return localUid;
}

async function saveCartToFirebase() {
  const uid = getActiveUID();
  console.log("[Firebase] Saving cart items for UID:", uid, S.cartItems);

  if (!window.db) {
    console.warn("[Firebase] Firestore not initialized yet. Cart will sync once connection establishes.");
    window._pendingCartSync = true;
    return;
  }

  try {
    // 1. Primary: Save to users collection document as requested
    await window.db.collection('users').doc(uid).set({
      cartItems: S.cartItems,
      cartCount: S.cartItems.length,
      cartSubtotal: S.cartItems.reduce((a, b) => a + b.price, 0),
      updatedAt: new Date().toISOString()
    }, { merge: true });

    // 2. Also save to dedicated 'carts' collection for easy database inspection
    await window.db.collection('carts').doc(uid).set({
      uid: uid,
      cartItems: S.cartItems,
      cartCount: S.cartItems.length,
      cartSubtotal: S.cartItems.reduce((a, b) => a + b.price, 0),
      updatedAt: new Date().toISOString()
    }, { merge: true });

    console.log("✓ [Firebase] Cart successfully saved to Firestore Database for UID:", uid, S.cartItems);
  } catch (err) {
    console.error("[Firebase] Error saving cart items to Firestore:", err);
  }
}

async function loadAllUserDataFromFirebase(uid) {
  if (!window.db || !uid) return;
  try {
    const userDoc = await window.db.collection('users').doc(uid).get();
    if (userDoc.exists) {
      const data = userDoc.data();
      console.log("✓ [Firebase] Hydrating complete user state from Firestore for UID:", uid, data);

      // 1. Cart Items
      if (Array.isArray(data.cartItems)) {
        S.cartItems = data.cartItems;
        window.cartItems = S.cartItems;
        updateCartUI(false);
      }

      // 2. Saved Quotes
      if (Array.isArray(data.quotes || data.savedQuotes)) {
        window.DB.setLocal('quotes', data.quotes || data.savedQuotes);
      }

      // 3. Orders
      if (Array.isArray(data.orders)) {
        window.DB.setLocal('orders', data.orders);
      }

      // 4. Addresses
      if (Array.isArray(data.addresses)) {
        window.DB.setLocal('addresses', data.addresses);
      }

      // 5. User Profile
      if (data.user || data.profile) {
        const u = data.user || data.profile;
        window.DB.setLocal('user', u);
        if (u.name) {
          const el = document.getElementById('prof-name');
          if (el) el.textContent = u.name;
          const authLbl = document.getElementById('auth-label');
          if (authLbl) authLbl.textContent = u.name.split(' ')[0];
        }
        if (u.city) {
          const cityEl = document.getElementById('prof-city');
          if (cityEl) cityEl.textContent = u.city;
        }
        if (u.photoURL) {
          const pImg = document.getElementById('prof-avatar-img');
          if (pImg) { pImg.src = u.photoURL; pImg.classList.remove('hidden'); }
          const pIcon = document.getElementById('prof-avatar-icon');
          if (pIcon) pIcon.classList.add('hidden');
          const nImg = document.getElementById('nav-user-photo');
          if (nImg) { nImg.src = u.photoURL; nImg.classList.remove('hidden'); }
          const nIcon = document.getElementById('nav-google-icon');
          if (nIcon) nIcon.classList.add('hidden');
        }
      }

      // 6. Messages
      if (Array.isArray(data.messages || data.advisorChat)) {
        window.DB.setLocal('messages', data.messages || data.advisorChat);
      }

      renderDatabaseUI();
    } else {
      // First visit: Initialize Firestore document with existing local baseline
      const initialPayload = {
        uid: uid,
        cartItems: S.cartItems || [],
        quotes: window.DB.get('quotes', []),
        orders: window.DB.get('orders', []),
        addresses: window.DB.get('addresses', []),
        user: window.DB.get('user', { name: 'Guest User', city: 'Bhatpara, WB' }),
        createdAt: new Date().toISOString()
      };
      await window.db.collection('users').doc(uid).set(initialPayload, { merge: true });
      console.log("✓ [Firebase] Initialized new Firestore document for UID:", uid);
    }
  } catch (err) {
    console.warn("[Firebase] Could not fetch complete user data from Firestore:", err);
  }
}

async function loadCartFromFirebase(uid) {
  if (!window.db || !uid) return;
  try {
    const userDoc = await window.db.collection('users').doc(uid).get();
    let loaded = false;

    if (userDoc.exists) {
      const data = userDoc.data();
      if (Array.isArray(data.cartItems)) {
        S.cartItems = data.cartItems;
        window.cartItems = S.cartItems;
        updateCartUI(false);
        loaded = true;
        console.log("✓ [Firebase] Loaded", S.cartItems.length, "cart items from users collection for UID:", uid);
      }
      if (Array.isArray(data.savedQuotes)) window.DB.set('quotes', data.savedQuotes);
      if (Array.isArray(data.orders)) window.DB.set('orders', data.orders);
      if (Array.isArray(data.addresses)) window.DB.set('addresses', data.addresses);
      renderDatabaseUI();
    }

    if (!loaded) {
      const cartDoc = await window.db.collection('carts').doc(uid).get();
      if (cartDoc.exists && Array.isArray(cartDoc.data().cartItems)) {
        S.cartItems = cartDoc.data().cartItems;
        window.cartItems = S.cartItems;
        updateCartUI(false);
        console.log("✓ [Firebase] Loaded", S.cartItems.length, "cart items from carts collection for UID:", uid);
      } else {
        await window.db.collection('users').doc(uid).set({
          uid: uid,
          cartItems: [],
          savedQuotes: [],
          orders: [],
          addresses: [],
          createdAt: new Date().toISOString()
        }, { merge: true });
      }
    }
  } catch (err) {
    console.warn("[Firebase] Could not fetch cart from Firestore:", err);
  }
}

function addToCart(id, quiet) {
  const it = STORE_ITEMS.find(i => i.id === id);
  if (!it) return;
  S.cartItems.push(it);
  window.cartItems = S.cartItems;
  updateCartUI(true);
  if (!quiet) toast(`${it.title} added to cart & saved to Firebase (+₹5 Greener India Pledge)`);
  saveCartToFirebase();
  window.DB.set('cartItems', S.cartItems);
}

function removeFromCart(id) {
  const at = S.cartItems.findIndex(i => i.id === id);
  if (at === -1) return;
  S.cartItems.splice(at, 1);
  window.cartItems = S.cartItems;
  updateCartUI(false);
  saveCartToFirebase();
  window.DB.set('cartItems', S.cartItems);
}

/* Writes the basket to the orders table and returns the reference to quote
   back. One record per unit, because the profile lists and warranty-tracks
   each device separately and keys its cards on the order id — so the ids stay
   unique per unit and the first of them is the customer-facing reference.

   This used to be the whole of checkout, called straight from the cart's
   button. It is now the last thing wizPlace() does, after the delivery and
   payment steps have been through. */
function executeCheckoutDatabase(ship, method) {
  if (S.cartItems.length === 0) return '';
  const orders = window.DB.get('orders', []);
  const placedAt = Date.now();
  let ref = '';
  S.cartItems.forEach(it => {
    const id = 'RS-' + Math.floor(10000 + Math.random() * 90000);
    if (!ref) ref = id;
    orders.unshift({
      id: id, title: it.title, price: it.price,
      status: 'Shipped (In Transit)', warrantyDays: 365,
      placedAt: placedAt, payment: method || '', ship: ship || null
    });
  });
  window.DB.set('orders', orders);
  return ref;
}

function openPDP(id) {
  const it = STORE_ITEMS.find(i => i.id === id);
  if (!it) return;
  S.pdpId = it.id;
  nav('pdp');
  document.getElementById('pdp-title').textContent = it.title;
  document.getElementById('pdp-sub').textContent = it.sub;
  document.getElementById('pdp-price').textContent = '₹' + it.price.toLocaleString('en-IN');
  document.getElementById('pdp-orig').textContent = '₹' + it.orig.toLocaleString('en-IN');
  document.getElementById('pdp-icon').className = it.icon + ' text-8xl text-[#284139]';
}

function addToCartFromPDP() {
  addToCart(S.pdpId);
  openModal('cart-modal');
}
function buyNow() {
  addToCart(S.pdpId);
  openModal('cart-modal');
}

/* ── 8c. The checkout wizard ─────────────────────────────────────────────
   "Proceed to Checkout" used to write the orders and close the cart in one
   click, which meant an order was placed before anything had been said about
   where it was going or how it was being paid for, and with no moment at
   which it could be called off.

   It is now four steps — delivery, payment, review, done — behind a rail that
   states the whole shape of the flow at once: how many steps there are, which
   one is open, and which are already behind you. Progress only moves on a
   step that validates, and a cleared step stays clickable so going back to
   fix an address costs one click rather than a restart.

   Nothing is written until the review step is confirmed. The cart is emptied
   in the same breath as the orders being written, so a double-submit cannot
   place the same basket twice, and the busy flag holds the button through the
   one interval in the flow that is not instant. */

const WIZ_LAST  = 4;
const WIZ_NAMES = ['Delivery', 'Payment', 'Review', 'Done'];

let wizStep = 1;      // 1..4
let wizPay  = 'upi';  // 'upi' | 'card' | 'cod'
let wizBusy = false;  // held across the place-order interval

const wizEl = id => document.getElementById(id);
const wizVal = id => (wizEl(id) ? wizEl(id).value.trim() : '');
const wizDigits = s => s.replace(/\D/g, '');

/* One entry per unit in S.cartItems, grouped by device for display. Shared
   with renderCart() so the cart panel and the review step can never disagree
   about what is in the basket. */
function cartLines() {
  const lines = [];
  S.cartItems.forEach(it => {
    const line = lines.find(l => l.item.id === it.id);
    if (line) line.qty++;
    else lines.push({ item: it, qty: 1 });
  });
  return lines;
}

function wizTotals() {
  const sub = S.cartItems.reduce((a, b) => a + b.price, 0);
  const pledge = S.cartItems.length ? 5 : 0;   // flat, per order
  return { sub: sub, pledge: pledge, total: sub + pledge };
}

function openCheckout() {
  if (!S.cartItems.length) { toast('Your cart is empty.'); return; }

  /* Prefilled from the last delivery on this device, falling back to the
     account. Neither is required to have anything in it. */
  const ship = window.DB.get('ship', {});
  const user = window.DB.get('user', {});
  wizEl('wiz-name').value  = ship.name || user.name || '';
  wizEl('wiz-phone').value = ship.phone || '';
  wizEl('wiz-addr').value  = ship.addr || '';
  wizEl('wiz-city').value  = ship.city || user.city || '';
  wizEl('wiz-pin').value   = ship.pin || '';

  wizStep = 1;
  wizBusy = false;
  setPayMethod(wizPay);
  if (typeof closeCart === 'function') closeCart();
  nav('checkout');
  wizRender();
}

/* The rail, the counter, the visible step and the two buttons all read off
   wizStep — there is one place the flow's position is kept. */
function wizRender() {
  const rail = wizEl('wiz-rail');
  rail.style.setProperty('--wiz-p', (wizStep - 1) / (WIZ_LAST - 1));
  rail.setAttribute('aria-valuenow', wizStep);
  rail.querySelectorAll('.wiz-node').forEach(node => {
    const n = +node.dataset.node;
    node.classList.toggle('done', n < wizStep);
    node.classList.toggle('now', n === wizStep);
  });

  wizEl('wiz-counter').textContent =
    'Step ' + wizStep + ' of ' + WIZ_LAST + ' · ' + WIZ_NAMES[wizStep - 1];

  document.querySelectorAll('.wiz-step').forEach(s => {
    s.classList.toggle('on', +s.dataset.step === wizStep);
  });

  /* The last step is its own pair of buttons, so the wizard's own footer goes
     away rather than sitting under them saying "Back". */
  wizEl('wiz-actions').style.display = wizStep === WIZ_LAST ? 'none' : 'flex';
  wizEl('wiz-back').style.display = wizStep === 1 ? 'none' : 'block';
  wizEl('wiz-next').textContent =
    wizStep === 3 ? 'Place order · ₹' + wizTotals().total.toLocaleString('en-IN')
                  : 'Continue →';
}

function wizFocus() {
  const first = document.querySelector('.wiz-step.on .wiz-input');
  if (first) first.focus();
}

function checkoutGo(n) {
  // Backwards only, and not once the order is placed.
  if (wizBusy || wizStep >= WIZ_LAST || n >= wizStep) return;
  wizStep = n;
  wizClearError();
  wizRender();
}

function checkoutBack() {
  if (wizBusy || wizStep <= 1) return;
  wizStep--;
  wizClearError();
  wizRender();
}

function checkoutNext() {
  if (wizBusy) return;
  if (wizStep === 3) return wizPlace();

  const bad = wizValidate(wizStep);
  if (bad) return wizFail(bad[0], bad[1]);

  wizStep++;
  wizClearError();
  if (wizStep === 3) wizReview();
  wizRender();
  wizFocus();
}

/* Returns [message, field id] for the first thing wrong on a step, or null.
   Ordered the way the fields are, so the message always names the field the
   focus lands on. */
function wizValidate(step) {
  if (step === 1) {
    if (wizVal('wiz-name').length < 2)          return ['Please enter the name the courier should ask for.', 'wiz-name'];
    if (wizDigits(wizVal('wiz-phone')).length !== 10) return ['A phone number needs 10 digits.', 'wiz-phone'];
    if (wizVal('wiz-addr').length < 8)          return ['The address needs a house or flat and a street.', 'wiz-addr'];
    if (wizVal('wiz-city').length < 2)          return ['Which city or town is this?', 'wiz-city'];
    if (wizDigits(wizVal('wiz-pin')).length !== 6)   return ['An Indian PIN code is 6 digits.', 'wiz-pin'];
    return null;
  }

  if (step === 2) {
    if (wizPay === 'cod') return null;

    if (wizPay === 'upi') {
      if (!/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(wizVal('wiz-vpa')))
        return ['A UPI ID looks like name@bank.', 'wiz-vpa'];
      return null;
    }

    const num = wizDigits(wizVal('wiz-card'));
    if (num.length < 15 || num.length > 16) return ['A card number is 15 or 16 digits.', 'wiz-card'];

    const exp = wizVal('wiz-exp').split('/');
    const mm = +exp[0], yy = +exp[1];
    if (!(mm >= 1 && mm <= 12) || !(yy >= 0)) return ['Expiry goes in as MM/YY.', 'wiz-exp'];
    /* Compared as year*12+month so December-to-January needs no special
       case; a card is good through the last day of its expiry month. */
    const now = new Date();
    const cardM = (2000 + yy) * 12 + mm;
    const nowM  = now.getFullYear() * 12 + (now.getMonth() + 1);
    if (cardM < nowM) return ['That card has expired.', 'wiz-exp'];
    if (wizDigits(wizVal('wiz-cvv')).length < 3) return ['The CVV is the 3 digits on the back.', 'wiz-cvv'];
    return null;
  }

  return null;
}

function wizFail(msg, id) {
  wizEl('wiz-error-msg').textContent = msg;
  wizEl('wiz-error').classList.remove('hidden');
  const f = wizEl(id);
  if (f) { f.classList.add('bad'); f.focus(); }
}

function wizClearError() {
  wizEl('wiz-error').classList.add('hidden');
  document.querySelectorAll('.wiz-input.bad')
    .forEach(f => f.classList.remove('bad'));
}

function setPayMethod(m) {
  wizPay = m;
  document.querySelectorAll('.pay-pill').forEach(p => {
    p.classList.toggle('active', p.dataset.pay === m);
  });
  ['upi', 'card', 'cod'].forEach(k => {
    wizEl('wiz-pay-' + k).classList.toggle('on', k === m);
  });
  wizClearError();
}

function wizPayLabel() {
  if (wizPay === 'cod') return 'Cash or UPI on delivery';
  if (wizPay === 'upi') return 'UPI · ' + (wizVal('wiz-vpa') || 'not set');
  const num = wizDigits(wizVal('wiz-card'));
  return 'Card ending ' + (num.slice(-4) || '—');
}

/* Step 3 is assembled rather than stored: it reads the cart and the two forms
   at the moment it opens, so an edit made by going back is always reflected. */
function wizReview() {
  wizEl('wiz-lines').innerHTML = cartLines().map(l => `
    <div class="flex items-center gap-3 p-2.5 rounded-xl border border-slate-100 bg-slate-50/70">
      <div class="w-9 h-9 rounded-lg bg-white border border-slate-100 flex items-center justify-center flex-shrink-0">
        <i class="${l.item.icon} text-[#284139]"></i>
      </div>
      <div class="min-w-0 flex-1">
        <p class="text-xs font-bold text-slate-900 truncate">${l.item.title}</p>
        <p class="text-[10px] text-slate-400 truncate">${l.item.sub}</p>
      </div>
      <p class="text-[11px] font-bold text-slate-400 flex-shrink-0">&times;${l.qty}</p>
      <p class="text-xs font-black text-[#284139] flex-shrink-0">₹${(l.item.price * l.qty).toLocaleString('en-IN')}</p>
    </div>
  `).join('');

  wizEl('wiz-sum-ship').textContent =
    wizVal('wiz-name') + '\n' + wizVal('wiz-addr') + '\n' +
    wizVal('wiz-city') + ' ' + wizVal('wiz-pin') + '\n' + wizVal('wiz-phone');
  wizEl('wiz-sum-ship').style.whiteSpace = 'pre-line';
  wizEl('wiz-sum-pay').textContent = wizPayLabel();

  const t = wizTotals();
  wizEl('wiz-sub').textContent    = '₹' + t.sub.toLocaleString('en-IN');
  wizEl('wiz-pledge').textContent = '₹' + t.pledge.toLocaleString('en-IN');
  wizEl('wiz-total').textContent  = '₹' + t.total.toLocaleString('en-IN');
}

function wizPlace() {
  if (wizBusy || !S.cartItems.length) return;
  wizBusy = true;

  const btn = wizEl('wiz-next');
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin mr-2"></i>Placing order…';

  const ship = {
    name:  wizVal('wiz-name'),
    phone: wizVal('wiz-phone'),
    addr:  wizVal('wiz-addr'),
    city:  wizVal('wiz-city'),
    pin:   wizVal('wiz-pin')
  };
  if (wizEl('wiz-save').checked) {
    window.DB.set('ship', ship);
    // Directly sync and store user shipping details into Cloud Firestore
    if (window.currentUserUID && window.db) {
      window.db.collection('users').doc(window.currentUserUID).set({
        shippingInfo: ship,
        customerName: ship.name,
        customerPhone: ship.phone,
        customerAddress: `${ship.addr}, ${ship.city} ${ship.pin}`,
        lastUpdated: new Date().toISOString()
      }, { merge: true }).catch(err => console.warn("Firestore shipping details sync error:", err));
    }
  }

  /* The only pause in the flow. It is there because an order that appears to
     be placed in nought milliseconds does not read as having been placed at
     all — not to fake a network the prototype does not have. */
  setTimeout(() => {
    const ref = executeCheckoutDatabase(ship, wizPayLabel());
    S.cartItems = [];
    updateCartUI(false);

    wizEl('wiz-ref').textContent = ref;
    wizBusy = false;
    btn.disabled = false;
    btn.textContent = 'Continue →';
    wizStep = WIZ_LAST;
    wizRender();
    renderDatabaseUI();
    launchConfetti();
    toast('Order ' + ref + ' placed. ₹5.00 tree donation confirmed.');
  }, 850);
}

/* Enter moves the wizard on, the way it would in a single form. Textareas
   keep their newline. */
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const modal = document.getElementById('checkout-modal');
  if (!modal || !modal.classList.contains('open')) return;
  if (e.target && e.target.tagName === 'TEXTAREA') return;
  e.preventDefault();
  checkoutNext();
});

/* Clear the red on a field as soon as it is being fixed, rather than making
   the reader press Continue again to find out. */
document.addEventListener('input', e => {
  if (e.target && e.target.classList && e.target.classList.contains('bad')) {
    e.target.classList.remove('bad');
    wizEl('wiz-error').classList.add('hidden');
  }
});

// Card fields format as they are typed: 4-digit groups, and MM/YY.
function wizFmtCard(el) {
  const d = wizDigits(el.value).slice(0, 16);
  el.value = d.replace(/(.{4})/g, '$1 ').trim();
}
function wizFmtExp(el) {
  const d = wizDigits(el.value).slice(0, 4);
  el.value = d.length > 2 ? d.slice(0, 2) + '/' + d.slice(2) : d;
}

/* ── 8b. Contact ───────────────────────────────────────────────────────── */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function submitContactForm(e) {
  e.preventDefault();
  const name  = document.getElementById('contact-name').value.trim();
  const email = document.getElementById('contact-email').value.trim();
  const topic = document.getElementById('contact-topic').value;
  const msg   = document.getElementById('contact-msg').value.trim();

  const err  = document.getElementById('contact-error');
  const errT = document.getElementById('contact-error-msg');
  const fail = (text, focus) => {
    errT.textContent = text;
    err.classList.remove('hidden');
    const el = document.getElementById(focus);
    if (el) el.focus();
  };

  if (!name)                 return fail('Please tell us your name.', 'contact-name');
  if (!EMAIL_RE.test(email)) return fail('That email address does not look right.', 'contact-email');
  if (msg.length < 10)       return fail('A little more detail helps us answer properly.', 'contact-msg');

  err.classList.add('hidden');

  const btn = document.getElementById('contact-submit-btn');
  const origBtnHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> Sending to ReSell...';
  }

  const record = {
    id: 'MSG-' + Math.floor(10000 + Math.random() * 90000),
    name, email, topic, message: msg,
    to: 'resell.labs.contactus@gmail.com',
    sentAt: new Date().toISOString()
  };

  const messages = window.DB.get('messages', []);
  messages.unshift(record);
  window.DB.set('messages', messages);

  // Also persist to Firestore if connected
  try {
    if (window.db) {
      await window.db.collection('contact_messages').doc(record.id).set(record);
    }
  } catch (_) {}

  let delivered = false;
  try {
    const res = await fetch('https://formsubmit.co/ajax/resell.labs.contactus@gmail.com', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        name,
        email,
        _replyto: email,
        _subject: `[ReSell Contact] ${topic} — from ${name}`,
        topic,
        message: msg,
        _template: 'table'
      })
    });
    if (res.ok) delivered = true;
  } catch (_) {}

  if (btn) {
    btn.disabled = false;
    btn.innerHTML = origBtnHtml;
  }

  if (delivered) {
    e.target.reset();
    toast(`Message sent to resell.labs.contactus@gmail.com! We'll reply to ${email} within 1 working day.`);
  } else {
    // Offline / file:// fallback: open pre-filled email directly to resell.labs.contactus@gmail.com
    const subj = encodeURIComponent(`[ReSell] ${topic} — ${name}`);
    const body = encodeURIComponent(`Name: ${name}\nReply-To: ${email}\nTopic: ${topic}\n\n${msg}`);
    window.location.href = `mailto:resell.labs.contactus@gmail.com?subject=${subj}&body=${body}`;
    e.target.reset();
    toast(`Opened your mail app to send directly to resell.labs.contactus@gmail.com.`);
  }
}


function askAdvisorAboutCurrentModel() {
  nav('advisor');
  setTimeout(() => {
    quickChat(`What is the optimal 14-day sell window for ${S.currentQuotedModel || 'my smartphone'}?`);
  }, 350);
}


/* ── 9. AI advisor chat ────────────────────────────────────────────────── */

function sendChat() {
  const inp = document.getElementById('chat-inp');
  const t = inp.value.trim();
  if (!t) return;
  inp.value = '';
  quickChat(t);
}

function _escapeChatHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const AdvisorMemory = {
  userName: null,
  lastDevice: null,
  history: []
};

function quickChat(promptText) {
  appendChatMsg('user', _escapeChatHtml(promptText));

  const log = document.getElementById('chat-log');
  const typing = document.createElement('div');
  typing.className = 'flex items-start gap-2.5 max-w-xl';
  typing.innerHTML = `
    <div class="w-8 h-8 rounded-full bg-[#284139] text-white flex items-center justify-center text-xs flex-shrink-0 mt-0.5">
      <i class="fa-solid fa-robot"></i>
    </div>
    <div class="bubble-bot p-4 rounded-2xl rounded-tl-none shadow-sm">
      <span class="typing-dots"><span></span><span></span><span></span></span>
    </div>`;
  log.appendChild(typing);
  log.scrollTop = log.scrollHeight;

  setTimeout(async () => {
    try {
      const reply = await generateUniversalAIResponse(promptText);
      typing.remove();
      appendChatMsg('bot', reply);
    } catch (_) {
      typing.remove();
      appendChatMsg('bot', 'I ran into a hiccup checking live knowledge — try asking again or rephrasing your question!');
    }
  }, 450);
}

function _findStoreMatches(q, typeFilter) {
  if (typeof STORE_ITEMS === 'undefined') return [];
  const stop = new Set(['the','for','and','with','what','price','cost','how','much','buy','sell','phone','laptop','tablet','part','parts','best','under','good','need','want','compare','versus']);
  const tokens = q.replace(/[^a-z0-9\s+]/g, ' ').split(/\s+/).filter(t => t.length >= 2 && !stop.has(t));
  if (!tokens.length) return [];
  return STORE_ITEMS
    .filter(it => !typeFilter || it.type === typeFilter)
    .map(it => {
      const hay = (it.title + ' ' + it.sub + ' ' + it.brand).toLowerCase();
      let score = 0;
      tokens.forEach(t => { if (hay.includes(t)) score += t.length; });
      if (hay.includes(q.trim())) score += 20;
      return { it, score };
    })
    .filter(x => x.score >= 4)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(x => x.it);
}

async function _fetchWikiSummary(topic) {
  try {
    const clean = topic.trim().replace(/[?!.]+$/, '');
    if (!clean || clean.length < 2) return null;
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(clean)}&limit=1&namespace=0&format=json&origin=*`;
    const sr = await fetch(searchUrl);
    if (!sr.ok) return null;
    const sdata = await sr.json();
    const title = sdata && sdata[1] && sdata[1][0];
    if (!title) return null;
    const sumUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
    const res = await fetch(sumUrl);
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.extract && data.type !== 'disambiguation') {
      return { title: data.title, extract: data.extract };
    }
  } catch (_) {}
  return null;
}

async function generateUniversalAIResponse(query) {
  const raw = String(query || '').trim();
  const q = raw.toLowerCase();
  AdvisorMemory.history.push(raw);

  // Saved profile name from DB or chat session
  const dbUser = window.DB ? window.DB.get('user', {}) : {};
  const knownName = AdvisorMemory.userName || (dbUser.isLoggedIn && dbUser.name ? dbUser.name : null);

  // 0. Personal identity & name memory
  const nameIntro = raw.match(/(?:my name is|call me|i am|i'm)\s+([a-zA-Z]{2,24})\b/i);
  if (nameIntro && !/(stressed|sad|tired|happy|broke|confused|worried|angry|lonely|sick|bored|hungry|student|looking|buying|selling|asking)/i.test(nameIntro[1])) {
    AdvisorMemory.userName = nameIntro[1];
    return `Nice to meet you, <strong>${_escapeChatHtml(AdvisorMemory.userName)}</strong>! I'll remember your name during our chat. How can I help you today — device advice, pricing, or something personal?`;
  }

  if (q.includes('what is my name') || q.includes("what's my name") || q.includes('do you know my name') || q.includes('who am i')) {
    return knownName
      ? `You're <strong>${_escapeChatHtml(knownName)}</strong>! ${dbUser.city ? `Your selected hub is <strong>${_escapeChatHtml(dbUser.city)}</strong>.` : ''}`
      : `I don't know your name yet — tell me <em>"My name is ..."</em> or sign in with Google in the top bar and I'll remember it!`;
  }

  // 1. Live Account / My Quotes / My Pickups / My Cart / My Location
  if (q.includes('my quote') || q.includes('my pickup') || q.includes('my repair') || q.includes('my cart') || q.includes('my order')) {
    const quotes = window.DB ? window.DB.get('quotes', []) : [];
    const repairs = window.DB ? window.DB.get('repairs', []) : [];
    const cart = (typeof S !== 'undefined' && S.cartItems) ? S.cartItems : [];
    return `<strong>Your Live ReSell Account Snapshot:</strong><br/>
    • <strong>Scheduled Repair Pickups:</strong> ${repairs.length}${repairs[0] ? ` (Latest: <em>${_escapeChatHtml(repairs[0].model)}</em> — ${repairs[0].date}, ${repairs[0].time})` : ''}<br/>
    • <strong>Saved Quotes:</strong> ${quotes.length}${quotes[0] ? ` (Latest: <em>${_escapeChatHtml(quotes[0].title)}</em> — ₹${Number(quotes[0].price || 0).toLocaleString('en-IN')})` : ''}<br/>
    • <strong>Items in Cart:</strong> ${cart.length}<br/>
    You can inspect full details in <strong>My Account</strong> or the <strong>Repair</strong> page.`;
  }

  // 2. Greetings, identity & small talk
  if (/^(hi|hello|hey|hii+|namaste|hola|good\s*(morning|afternoon|evening|night)|yo|sup)\b/.test(q) && q.split(/\s+/).length <= 5) {
    const hiName = knownName ? `, <strong>${_escapeChatHtml(knownName)}</strong>` : '';
    return `Hey${hiName}! I'm the <strong>ReSell AI Advisor</strong>. You can ask me <em>literally anything</em>:<br/>
    • <strong>Hardware &amp; Market:</strong> Prices, quotes, comparisons, or OEM parts for any phone, laptop, or tablet.<br/>
    • <strong>Personal &amp; Life Questions:</strong> Stress, career/study choices, relationships, habits, gift ideas, or tough decisions.<br/>
    • <strong>Everyday Help:</strong> Math, GST/EMI, time/date, or general knowledge.<br/>
    What's on your mind?`;
  }

  if (q.includes('who are you') || q.includes('your name') || q.includes('what are you') || q.includes('how are you') || q.includes('how r u')) {
    return `I'm doing great${knownName ? `, ${_escapeChatHtml(knownName)}` : ''} — thanks for asking! I'm <strong>ReSell's AI Advisor</strong>, here for both hardware/market decisions and any personal, life, or general questions you want to talk through.`;
  }

  if (/^(thanks|thank you|thx|ty|appreciated|awesome|great|cool|ok|okay)\b/.test(q) && q.split(/\s+/).length <= 6) {
    return `Anytime${knownName ? `, ${_escapeChatHtml(knownName)}` : ''}! I'm right here whenever you want to talk or check anything else.`;
  }

  // 3. Time & Date
  if (q.includes('what time') || q.includes('current time') || q.includes('time is it') || q.includes("today's date") || q.includes('what date') || q.includes('what day is it')) {
    const now = new Date();
    return `Right now it's <strong>${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</strong> on <strong>${now.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</strong>.`;
  }

  // 4. Personal / Emotional / Relationships / Study / Career / Health & Habits
  if (q.includes('lonely') || q.includes('alone') || q.includes('breakup') || q.includes('heartbreak') || q.includes('girlfriend') || q.includes('boyfriend') || q.includes('crush') || q.includes('relationship') || q.includes('friend') || q.includes('fight with')) {
    return `Relationship &amp; personal moments can feel really heavy${knownName ? `, ${_escapeChatHtml(knownName)}` : ''}. A few honest principles that usually help:<br/>
    • <strong>Give feelings room first:</strong> Don't send big messages while emotions are peaking — sleep on heated replies.<br/>
    • <strong>Speak in "I feel" statements:</strong> Share how something affected you rather than guessing the other person's motives.<br/>
    • <strong>If you're feeling lonely:</strong> Reach out to one person you trust for a low-pressure call or walk — small connection beats overthinking alone. Want to share what happened?`;
  }

  if (q.includes('stress') || q.includes('sad') || q.includes('depress') || q.includes('anxious') || q.includes('anxiety') || q.includes('overwhelmed') || q.includes('tired') || q.includes('burnout') || q.includes('bad day') || q.includes('cry')) {
    return `I'm glad you said something${knownName ? `, ${_escapeChatHtml(knownName)}` : ''}. When everything feels like too much:<br/>
    1. <strong>Shrink the horizon:</strong> Don't solve the whole week tonight — pick just <em>one</em> tiny 5-minute action (drink water, step outside, or tidy one corner).<br/>
    2. <strong>Box breathing (60 sec):</strong> Inhale 4s · Hold 4s · Exhale 4s · Hold 4s — it physically lowers your heart rate.<br/>
    3. If you want to vent about what's weighing on you, I'm listening — no judgment.`;
  }

  if (q.includes('career') || q.includes('interview') || q.includes('resume') || q.includes('study') || q.includes('exam') || q.includes('focus') || q.includes('procrastinat') || q.includes('lazy') || q.includes('motivat')) {
    return `<strong>Practical Focus &amp; Career/Study Strategy:</strong><br/>
    • <strong>Beat procrastination with the 5-Minute Rule:</strong> Tell yourself you only have to work on it for 5 minutes. Starting is 80% of the friction.<br/>
    • <strong>For exams/interviews:</strong> Active recall (explaining concepts out loud or solving mock questions) beats re-reading notes 3× over.<br/>
    • <strong>Career clarity:</strong> Optimize for skills that compound + people you learn fast from. Tell me what field or exam you're facing if you want tailored steps!`;
  }

  if (q.includes('sleep') || q.includes('insomnia') || q.includes('workout') || q.includes('gym') || q.includes('fitness') || q.includes('diet') || q.includes('weight') || q.includes('health')) {
    return `<strong>Simple Daily Health Foundations:</strong><br/>
    • <strong>Sleep:</strong> Dim screens 45 min before bed, keep wake-up time consistent within 30 min, and skip caffeine after 2 PM.<br/>
    • <strong>Fitness &amp; Energy:</strong> 20–30 min brisk walk or resistance work + protein at breakfast + 2.5L water beats extreme short-lived plans every time.<br/>
    <em>(Note: for medical symptoms, always check with a qualified doctor.)</em>`;
  }

  if (q.includes('meaning of life') || q.includes('happy') || q.includes('happiness') || q.includes('purpose') || q.includes('confidence') || q.includes('insecure')) {
    return `Most lasting confidence and fulfillment come from two quiet habits: <strong>keeping small promises you make to yourself</strong> (even tiny daily ones) and <strong>investing in people &amp; craft you genuinely care about</strong>. Confidence isn't a personality trait you're born with — it's proof built by small wins.`;
  }

  // 5. Generic decision helper ("should I ... or ...", "help me decide")
  const vsDecision = raw.match(/should\s+i\s+(.+?)\s+or\s+(.+?)(?:\?|$)/i);
  if (vsDecision && !q.includes('repair or sell') && !q.includes('iphone') && !q.includes('samsung') && !q.includes('pixel')) {
    return `<strong>Quick Decision Framework — "${_escapeChatHtml(vsDecision[1])}" vs. "${_escapeChatHtml(vsDecision[2])}":</strong><br/>
    1. <strong>The 10-10-10 Test:</strong> How will you feel about each choice in <em>10 days</em>, <em>10 months</em>, and <em>10 years</em>?<br/>
    2. <strong>Reversibility:</strong> If one option is easy to undo later, try that first; if one builds long-term skills, health, or savings, bias toward that.<br/>
    3. <strong>Gut check:</strong> Imagine flipping a coin — notice which side you secretly hope it lands on!`;
  }

  // 6. Urgent device safety (swollen battery, water drop)
  if (q.includes('swollen') || q.includes('bulging') || q.includes('smoke') || q.includes('hot battery') || q.includes('explod')) {
    return `<strong>Important Safety First:</strong><br/>
    • Power the device <strong>off immediately</strong> and do <strong>not</strong> plug it into a charger or press down on the screen.<br/>
    • Keep it in a cool, ventilated spot away from flammable items.<br/>
    • Do not puncture the battery. Book a <strong>Zero-Cycle Battery Swap</strong> in <em>Repair</em> (from ₹1,190) — our ESD-safe courier handles swollen cells safely.`;
  }

  if (q.includes('dropped in water') || q.includes('fell in water') || q.includes('wet') || q.includes('rain') || q.includes('liquid')) {
    return `<strong>Quick Water-Damage Rescue Steps (Do This Right Now):</strong><br/>
    1. <strong>Power off immediately</strong> and remove the SIM tray/case — do <em>not</em> charge it or shake it hard.<br/>
    2. <strong>Skip the rice!</strong> Rice dust &amp; starch actually corrode ports. Gently pat dry with a microfiber cloth and leave it in front of a fan.<br/>
    3. Book <strong>Liquid &amp; Corrosion Revival</strong> (from ₹1,690) in <em>Repair</em> — we do an ultrasonic IPA bath to save both your board and your photos.`;
  }

  // 7. Data privacy & financial/gift advice
  if (q.includes('photo') || q.includes('data') || q.includes('privacy') || q.includes('wipe') || q.includes('backup') || q.includes('whatsapp') || q.includes('banking') || q.includes('upi')) {
    return `<strong>Your Personal Data &amp; Privacy Checklist:</strong><br/>
    • <strong>If Repairing:</strong> Our <em>Repair Studio</em> repairs hardware <strong>without wiping your storage</strong> — your photos, chats, and apps stay intact.<br/>
    • <strong>If Selling:</strong> Back up photos to Google Photos / iCloud, back up WhatsApp chats, sign out of Apple ID / Google Account (removes Activation/FRP Lock), then run <em>Erase All Content &amp; Settings</em>.<br/>
    • Every traded device at ReSell also undergoes a <strong>NIST 800-88 certified wipe</strong> at our hub.`;
  }

  if (q.includes('cash') || q.includes('money') || q.includes('urgent') || q.includes('broke') || q.includes('job') || q.includes('loan') || q.includes('afford') || q.includes('save money')) {
    return `<strong>Honest Financial Tip:</strong><br/>
    • If you need quick cash, <strong>Sell &amp; Disassemble</strong> gives you an instant quote and <strong>same-day UPI/bank payout</strong> at doorstep pickup — even if your screen or battery is broken.<br/>
    • If you're trying to save money and your current device's motherboard works, a <strong>₹1,190–₹2,490 repair</strong> or buying a <strong>1-year-warranty refurbished phone</strong> (from ₹8,999 in our Storefront) usually saves 40–60% vs. buying brand new.`;
  }

  if (q.includes('gift') || q.includes('mom') || q.includes('dad') || q.includes('mother') || q.includes('father') || q.includes('parents') || q.includes('student') || q.includes('college')) {
    return `<strong>Thoughtful Recommendations Based on Who It's For:</strong><br/>
    • <strong>For Parents (Easy, Reliable, Great Battery):</strong> <em>Moto G54 5G</em> (₹10,999 · 6000mAh), <em>Samsung Galaxy A54 5G</em> (₹17,999), or <em>Apple iPhone 13</em> (₹29,499).<br/>
    • <strong>For Students (Performance + Value):</strong> <em>OnePlus Nord 4 5G</em> (₹23,499), <em>Realme GT 6T 5G</em> (₹21,499), or <em>Google Pixel 7a</em> (₹20,999).<br/>
    • Every device in <strong>Storefront</strong> ships with a <strong>1-year certified warranty</strong>.`;
  }

  // 8. Percentages, GST, Discounts & Arithmetic Math
  const pctMatch = q.match(/(\d+(?:\.\d+)?)\s*%\s*(?:of|on|gst\s*on)\s*₹?\s*(\d+(?:,\d{3})*(?:\.\d+)?)/);
  if (pctMatch) {
    const pct = parseFloat(pctMatch[1]);
    const base = parseFloat(pctMatch[2].replace(/,/g, ''));
    const part = (pct / 100) * base;
    return `<strong>Quick Calculation:</strong><br/>
    • <strong>${pct}%</strong> of ₹${base.toLocaleString('en-IN')} = <strong>₹${part.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</strong><br/>
    • Base + ${pct}% = <strong>₹${(base + part).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</strong> · Base - ${pct}% = <strong>₹${(base - part).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</strong>`;
  }

  const cleanMath = q.replace(/^(?:what is|calculate|solve|=)\s*/i, '').replace(/[?=]+$/g, '').trim();
  if (/^[\d\s+\-*/().]+$/.test(cleanMath) && /\d/.test(cleanMath) && /[+\-*/]/.test(cleanMath)) {
    try {
      const ans = Function('"use strict";return (' + cleanMath + ')')();
      if (Number.isFinite(ans)) {
        return `<strong>Result:</strong> <code>${_escapeChatHtml(cleanMath)}</code> = <strong>${Number(ans.toFixed(4))}</strong>`;
      }
    } catch (_) {}
  }

  // 9. Side-by-Side Device Comparison ("X vs Y")
  const vsMatch = q.match(/(?:compare\s+)?([a-z0-9\s+"'-]+?)\s+(?:vs\.?|versus)\s+([a-z0-9\s+"'-]+)/i);
  if (vsMatch) {
    const aHits = _findStoreMatches(vsMatch[1], 'dev');
    const bHits = _findStoreMatches(vsMatch[2], 'dev');
    if (aHits.length && bHits.length) {
      const a = aHits[0], b = bHits[0];
      const diff = Math.abs(a.price - b.price);
      const cheaper = a.price <= b.price ? a.title : b.title;
      return `<strong>Side-by-Side Storefront Comparison:</strong><br/>
      • <strong>${a.title}</strong> — <strong>₹${a.price.toLocaleString('en-IN')}</strong> (${a.sub})<br/>
      • <strong>${b.title}</strong> — <strong>₹${b.price.toLocaleString('en-IN')}</strong> (${b.sub})<br/>
      • <strong>Price Gap:</strong> ₹${diff.toLocaleString('en-IN')} (<em>${cheaper}</em> saves you more, and both include a 1-year certified warranty).`;
    }
  }

  // 10. Budget queries ("under 15000", "under 25k", "below 30000", "budget")
  const budgetMatch = q.match(/(?:under|below|around|budget|within|max)\s*₹?\s*(\d{1,3}(?:,\d{3})*|\d+)\s*(k)?/);
  if (budgetMatch || q.includes('cheap') || q.includes('budget phone')) {
    let maxPrice = 20000;
    if (budgetMatch) {
      maxPrice = parseInt(budgetMatch[1].replace(/,/g, ''), 10);
      if (budgetMatch[2] === 'k' || maxPrice < 500) maxPrice *= 1000;
    }
    const picks = (typeof STORE_ITEMS !== 'undefined' ? STORE_ITEMS : [])
      .filter(i => i.type === 'dev' && i.price <= maxPrice && i.series !== 'vintage')
      .sort((a, b) => b.price - a.price)
      .slice(0, 4);
    if (picks.length) {
      const list = picks.map(p => `• <strong>${p.title}</strong> — ₹${p.price.toLocaleString('en-IN')} <span class="text-slate-500">(${p.sub})</span>`).join('<br/>');
      return `<strong>Best Certified Phones Under ₹${maxPrice.toLocaleString('en-IN')}:</strong><br/>${list}<br/>All include a <strong>1-year warranty</strong> in Storefront → Buy Devices.`;
    }
  }

  // 11. Jokes / Fun
  if (q.includes('joke') || q.includes('funny') || q.includes('laugh')) {
    return `Why did the smartphone go to therapy? Because it lost its <em>charging</em> boundaries and felt completely <em>drained</em>! 😄<br/>Ask me another joke, a personal question, or any device price anytime.`;
  }

  // 12. Repair vs Sell decision
  if (q.includes('repair or sell') || q.includes('fix or sell') || q.includes('worth fixing') || q.includes('worth repairing') || q.includes('should i repair') || q.includes('should i sell')) {
    return `<strong>The 40% Rule (Repair vs. Sell):</strong><br/>
    • <strong>Repair it</strong> if your motherboard works and the repair cost is under <strong>40% of the phone's resale value</strong> (e.g., battery swap ₹1,190 or glass reglaze). You'll get 1.5–2+ more years with a 6-month warranty.<br/>
    • <strong>Sell &amp; Disassemble it</strong> if both the OLED display and logic board are damaged, or if the device is 4+ years old and you want cash toward an upgrade.`;
  }

  // 13. Live Catalog & Parts Lookup (50 phones + 102 OEM parts + laptops)
  const wantParts = q.includes('part') || q.includes('oem') || q.includes('screen') || q.includes('display') || q.includes('battery') || q.includes('camera') || q.includes('motherboard') || q.includes('logic board');
  const storeHits = _findStoreMatches(q, wantParts ? 'parts' : null);
  if (storeHits.length) {
    AdvisorMemory.lastDevice = storeHits[0].title;
    const lines = storeHits.map(it =>
      `• <strong>${it.title}</strong> (${it.type === 'parts' ? 'OEM Part' : 'Certified Device'}) — <strong>₹${it.price.toLocaleString('en-IN')}</strong> <span class="text-slate-500 line-through">₹${it.orig.toLocaleString('en-IN')}</span><br/>&nbsp;&nbsp;<span class="text-[11px] text-slate-500">${it.sub}</span>`
    ).join('<br/>');
    return `<strong>Live ReSell Catalog Match for "${_escapeChatHtml(raw)}":</strong><br/>${lines}<br/>You can inspect or add any of these in <strong>Storefront</strong>.`;
  }

  // 14. Repair / warranty / pickup / contact FAQs
  if (q.includes('repair') || q.includes('doorstep') || q.includes('cracked') || q.includes('broken')) {
    return `<strong>ReSell Repair Studio (Phones, Laptops &amp; Tablets):</strong><br/>
    • Free insured doorstep pickup in an ESD-safe sleeve, optional 4G backup phone (<em>only for calls &amp; SMS</em>), and <strong>no storage wipe</strong>.<br/>
    • You only pay via UPI/card/cash <strong>after inspecting</strong> the repaired device at delivery, backed by a <strong>6-month warranty</strong>.`;
  }

  if (q.includes('contact') || q.includes('email') || q.includes('support') || q.includes('human')) {
    return `You can reach our Bhatpara hub team directly at <strong>resell.labs.contactus@gmail.com</strong> or via the <strong>Talk to a real human</strong> form at the bottom of the Home page.`;
  }

  if (q.includes('warranty') || q.includes('pickup') || q.includes('delivery') || q.includes('how does resell work') || q.includes('how it works')) {
    return `<strong>How ReSell Works:</strong><br/>
    • <strong>Sell &amp; Disassemble:</strong> Pick your phone, laptop, or tablet → see live component-by-component value → schedule free doorstep pickup &amp; instant payout.<br/>
    • <strong>Storefront:</strong> Certified refurbished devices come with a <strong>1-year warranty</strong>; harvested OEM parts are QC-tested.<br/>
    • <strong>Repair:</strong> Custom module-level repair with a <strong>6-month warranty</strong> and pay-after-delivery.`;
  }

  // 15. General knowledge / factual questions via Wikipedia CORS REST API
  const gkTopic = raw.replace(/^(?:who is|who was|what is|what are|what was|where is|when did|why is|why do|define|explain|tell me about)\s+/i, '').trim();
  if (gkTopic.length >= 2 && raw.split(/\s+/).length <= 10) {
    const wiki = await _fetchWikiSummary(gkTopic);
    if (wiki && wiki.extract) {
      const shortExtract = wiki.extract.length > 420 ? wiki.extract.slice(0, 420).replace(/\s+\S*$/, '') + '…' : wiki.extract;
      return `<strong>${_escapeChatHtml(wiki.title)}:</strong><br/>${_escapeChatHtml(shortExtract)}`;
    }
  }

  // 16. Thoughtful, genuinely conversational fallback for any other personal or open-ended question
  return `Thanks for asking about <em>"${_escapeChatHtml(raw)}"</em>${knownName ? `, ${_escapeChatHtml(knownName)}` : ''}.<br/>
  • If this is a <strong>personal situation or decision</strong>, tell me the two options you're weighing or what's bothering you, and I'll help you break it down clearly.<br/>
  • If it's about <strong>devices, budgets, or repairs</strong>, share the model or your budget (e.g., <em>"best phone under 20k"</em>, <em>"iPhone 15 vs Pixel 8"</em>, or <em>"my pickups"</em>) and I'll give you exact numbers right away.`;
}

function appendChatMsg(sender, html) {
  const log = document.getElementById('chat-log');
  const div = document.createElement('div');
  if (sender === 'user') {
    div.className = 'flex justify-end';
    div.innerHTML = `<div class="bubble-user p-3.5 text-xs sm:text-sm max-w-sm rounded-2xl rounded-tr-none shadow-sm">${html}</div>`;
  } else {
    div.className = 'flex items-start gap-2.5 max-w-xl';
    div.innerHTML = `
      <div class="w-8 h-8 rounded-full bg-[#284139] text-white flex items-center justify-center text-xs flex-shrink-0 mt-0.5">
        <i class="fa-solid fa-robot"></i>
      </div>
      <div class="bubble-bot p-4 text-xs sm:text-sm text-slate-800 rounded-2xl rounded-tl-none shadow-sm space-y-1">${html}</div>
    `;
  }
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

function resetChat() {
  document.getElementById('chat-log').innerHTML = `
    <div class="flex items-start gap-2.5 max-w-xl">
      <div class="w-8 h-8 rounded-full bg-[#284139] text-white flex items-center justify-center text-xs flex-shrink-0 mt-0.5">
        <i class="fa-solid fa-robot"></i>
      </div>
      <div class="bubble-bot p-4 text-xs sm:text-sm text-slate-800 rounded-2xl rounded-tl-none shadow-sm">
        <p>Chat cleared. Ask about any smartphone brand or model depreciation curve.</p>
      </div>
    </div>
  `;
}


/* ── 10. Pickup scheduling, hub location & avatar ──────────────────────── */

function selectPickupDate(btn) {
  document.querySelectorAll('.pickup-date-btn').forEach(b => {
    b.className = 'pickup-date-btn p-2.5 rounded-xl border border-slate-200 text-slate-700 font-bold text-xs text-center transition-colors';
  });
  btn.className = 'pickup-date-btn p-2.5 rounded-xl border border-[#284139] bg-teal-50 text-[#284139] font-bold text-xs text-center transition-colors';
}

function confirmPickup() {
  const sel = document.querySelector('.pickup-date-btn.bg-teal-50');
  const day = sel ? sel.textContent.trim().toLowerCase() : 'tomorrow';
  closeModal('pickup-modal');
  toast('Doorstep pickup confirmed for ' + day + '!');
  launchConfetti();
}

function setLoc(name, label) {
  // loc-label lives in My Account, hub-name on the home page — guard both.
  const lbl = document.getElementById('loc-label');
  const hub = document.getElementById('hub-name');
  const repHub = document.getElementById('rep-hub-name');
  const repChip = document.getElementById('rep-hub-chip');
  if (lbl) lbl.textContent = label;
  if (hub) hub.textContent = name;
  if (repHub) repHub.textContent = name;
  if (repChip) repChip.textContent = name;
  const user = window.DB.get('user', {});
  user.city = name;
  window.DB.set('user', user);
  closeModal('loc-modal');
  toast('Location Hub updated & saved to Firebase: ' + name);
}

function previewAvatar(event) {
  const file = event.target.files[0];
  if (file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = e.target.result;
      const img = document.getElementById('prof-avatar-img');
      img.src = dataUrl;
      img.classList.remove('hidden');
      document.getElementById('prof-avatar-icon').classList.add('hidden');

      const navImg = document.getElementById('nav-user-photo');
      if (navImg) { navImg.src = dataUrl; navImg.classList.remove('hidden'); }
      const navIcon = document.getElementById('nav-google-icon');
      if (navIcon) navIcon.classList.add('hidden');

      const user = window.DB.get('user', {});
      user.photoURL = dataUrl;
      window.DB.set('user', user);
      toast('Profile photo updated & saved to Firebase');
    };
    reader.readAsDataURL(file);
  }
}

// ─── ANIMATION ENGINE (eye candy, honors prefers-reduced-motion) ───

/* ── 11. Motion, scroll effects & progressive reveal ───────────────────── */

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function animateCounters() {
  document.querySelectorAll('[data-count]').forEach(el => {
    const target = parseInt(el.dataset.count, 10);
    const prefix = el.dataset.prefix || '';
    const suffix = el.dataset.suffix || '';
    const render = (n) => { el.textContent = prefix + n.toLocaleString('en-IN') + suffix; };
    if (prefersReducedMotion()) { render(target); return; }
    const t0 = performance.now(), dur = 1400;
    const step = (t) => {
      const p = Math.min((t - t0) / dur, 1);
      const eased = 1 - Math.pow(1 - p, 3);
      render(Math.round(target * eased));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

function launchConfetti() {
  if (prefersReducedMotion()) return;
  const colors = ['#284139', '#809076', '#F8D794', '#B86830', '#F3C255', '#111A19'];
  for (let i = 0; i < 44; i++) {
    const bit = document.createElement('div');
    bit.className = 'confetti-bit';
    bit.style.left = (Math.random() * 100) + 'vw';
    bit.style.background = colors[Math.floor(Math.random() * colors.length)];
    bit.style.animationDuration = (1.4 + Math.random() * 1.5) + 's';
    bit.style.animationDelay = (Math.random() * 0.35) + 's';
    bit.style.width = (6 + Math.random() * 6) + 'px';
    document.body.appendChild(bit);
    setTimeout(() => bit.remove(), 3500);
  }
}

function scrollToSection(id) {
  const el = document.getElementById(id);
  if (el) el.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
}

// Reveal home sections as they enter the viewport; counters fire with their section
(function initScrollReveal() {
  const blocks = document.querySelectorAll('.reveal');
  if (!('IntersectionObserver' in window)) {
    blocks.forEach(b => b.classList.add('in-view'));
    animateCounters();
    return;
  }
  const show = (b) => {
    b.dataset.revealed = '1';
    b.classList.add('in-view');
    if (b.id === 'sec-impact') animateCounters();
    io.unobserve(b);
  };

  const io = new IntersectionObserver((entries) => {
    entries.forEach(en => { if (en.isIntersecting) show(en.target); });
  }, { threshold: 0, rootMargin: '0px 0px -12% 0px' });
  blocks.forEach(b => io.observe(b));

  // Blocks sitting on the first screen still have to animate. The old pass ran
  // synchronously during parse — before the first paint and before the Tailwind
  // CDN had injected its stylesheet — so every section measured near y=0 and
  // got .in-view in the same frame it was created, skipping the transition
  // entirely (the Breakdown section, first .reveal on the page, always lost it).
  // Deferring past two frames lets the opacity:0 state paint and the layout
  // settle first; the stagger then resolves the first screen top-down.
  const revealVisible = (stagger) => {
    let i = 0;
    blocks.forEach(b => {
      if (b.dataset.revealed) return;
      if (b.getBoundingClientRect().top >= window.innerHeight * 0.88) return;
      b.dataset.revealed = '1';                 // claim it so a later pass can't jump the queue
      if (stagger) setTimeout(() => show(b), i++ * 140);
      else show(b);
    });
  };

  const firstPass = () => revealVisible(!prefersReducedMotion());
  requestAnimationFrame(() => requestAnimationFrame(firstPass));
  window.addEventListener('load', () => revealVisible(false));
})();

// ── Home ambience ──────────────────────────────────────────────────────────
// The ground warms and cools with the section you are in: green at the
// masthead, through sage and gold, into terracotta, and back to green at the
// close. Each stop carries the two washes for the fixed #ambient layer plus
// the section's own accent pair, so the eyebrows, rules and hairlines travel
// with the ground rather than sitting at a fixed rust against it.
//
//   amb   the two radial washes on the ambient layer
//   acc   saturated hue — rules, marks, the dot rail
//   ink   the same hue shaded far enough to carry 11px bold on ivory
const AMBIENCE = [
  { id: 'sec-hero',     glow: [40, 65, 57, .12], amb: ['#E7EFE7', '#F7F4EB'], acc: '#284139', ink: '#284139' },
  { id: 'sec-worth',    glow: [40, 65, 57, .12], amb: ['#E9F0E7', '#F5F5EC'], acc: '#37574B', ink: '#2E4A3F' },
  { id: 'sec-trust',    glow: [128,144,118, .12], amb: ['#EDF1E4', '#F7F5EA'], acc: '#6A785F', ink: '#55614C' },
  { id: 'sec-impact',   glow: [233,167, 34, .16], amb: ['#FBF0D2', '#F8F3E3'], acc: '#B0740C', ink: '#8D5A0E' },
  { id: 'sec-how',      glow: [233,167, 34, .14], amb: ['#FAECD6', '#F9F1E2'], acc: '#B0740C', ink: '#8D5A0E' },
  { id: 'sec-store',    glow: [184,104, 48, .16], amb: ['#F9E6D6', '#F8EFE4'], acc: '#B86830', ink: '#9C5426' },
  { id: 'sec-repair',   glow: [ 40, 65, 57, .14], amb: ['#E9EFE9', '#F6F4EA'], acc: '#284139', ink: '#1E3129' },
  { id: 'sec-activity', glow: [184,104, 48, .12], amb: ['#F3E9DD', '#F2F1E6'], acc: '#9C5426', ink: '#7D411F' },
  { id: 'sec-cta',      glow: [40, 65, 57, .16], amb: ['#E4EDE6', '#F6F4EB'], acc: '#37574B', ink: '#284139' },
  { id: 'sec-contact',  glow: [40, 65, 57, .16], amb: ['#E4EDE6', '#F6F4EB'], acc: '#37574B', ink: '#284139' }
];

const hx = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
const mix = (a, b, t) => {
  const x = hx(a), y = hx(b);
  return '#' + [0, 1, 2].map(i => Math.round(x[i] + (y[i] - x[i]) * t).toString(16).padStart(2, '0')).join('');
};
const mixGlow = (a, b, t) =>
  `rgba(${[0, 1, 2].map(i => Math.round(a[i] + (b[i] - a[i]) * t)).join(',')},${(a[3] + (b[3] - a[3]) * t).toFixed(3)})`;

// Top progress bar + active section dot on the rail (rAF-throttled: one layout read per frame)
(function initScrollUI() {
  const bar = document.getElementById('scroll-progress');
  const bars = ['site-header', 'mobile-nav'].map(id => document.getElementById(id)).filter(Boolean);
  const dots = Array.from(document.querySelectorAll('.sec-dot'));
  let queued = false;
  let lastY = window.scrollY;
  const measure = () => {
    queued = false;

    /* ── Reads first, then writes ──────────────────────────────────────
       These were interleaved: the progress bar written, then the section
       rectangles read, then the ambience custom properties written, then
       the rail's rectangles read. Every read that follows a write makes
       the browser flush style and layout synchronously to answer it, so a
       single scroll frame paid for three full layouts. Identical work,
       reordered — everything measured while the tree is still clean, and
       nothing written until nothing is left to ask. */
    const max     = document.documentElement.scrollHeight - window.innerHeight;
    const scrollY = Math.max(0, window.scrollY);
    const line    = window.innerHeight * 0.35;
    const onHome  = S.page === 'home';

    // Where the sight line falls between two consecutive sections, 0..1.
    const tops = onHome ? AMBIENCE.map(a => {
      const el = document.getElementById(a.id);
      return el ? el.getBoundingClientRect().top - line : Infinity;
    }) : null;

    let current = null;
    if (onHome && dots.length) {
      current = dots[0];
      for (let k = 0; k < dots.length; k++) {
        const sec = document.getElementById(dots[k].dataset.sec);
        if (sec && sec.getBoundingClientRect().top <= line) current = dots[k];
      }
      /* The last section is shorter than the sight line is deep, so the page
         runs out of scroll before its top can rise to 35% of the viewport and
         the rail freezes one dot short of the end. It is not a rounding margin
         either: the taller the window the wider the miss, and the rail only
         shows from 1280px up, so tall windows are the common case, not the
         edge. At the foot of the document there is nothing below to point at,
         so the last dot is the answer whatever the sight line says. */
      if (max > 0 && scrollY >= max - 2) current = dots[dots.length - 1];
    }

    /* ── nothing below this line reads layout ── */
    bar.style.width = (max > 0 ? (scrollY / max) * 100 : 0) + '%';

    // Top header and bottom mobile bar retract on scroll down and return on
    // scroll up (CSS keeps both to mobile widths). The 6px threshold ignores
    // jitter and rubber-band overscroll; near the top the bars are always shown.
    if (bars.length) {
      if (Math.abs(scrollY - lastY) > 6) {
        const hide = scrollY > lastY && scrollY > 120;
        bars.forEach(b => b.classList.toggle('nav-hidden', hide));
        lastY = scrollY;
      }
      if (scrollY <= 120) bars.forEach(b => b.classList.remove('nav-hidden'));
    }

    if (!onHome) {
      // Off the home page the ambience holds at the masthead's colours.
      if (ambKey !== 'off') { ambKey = 'off'; paintAmbience(0, 0); }
      return;
    }

    let i = 0;
    while (i < tops.length - 1 && tops[i + 1] <= 0) i++;
    const span = tops[i + 1] === undefined || !isFinite(tops[i + 1]) ? 0 : tops[i + 1] - tops[i];
    const t = span > 0 ? Math.min(1, Math.max(0, -tops[i] / span)) : 0;

    // Quantised to 1/24 of a step: the eye cannot read finer than that on a
    // wash this soft, and it keeps a full-viewport gradient repaint off all
    // but a few dozen frames of the whole scroll.
    const key = i + ':' + Math.round(t * 24);
    if (key !== ambKey) { ambKey = key; paintAmbience(i, Math.round(t * 24) / 24); }

    if (current) dots.forEach(d => d.classList.toggle('active', d === current));
  };

  let ambKey = null;
  const root = document.documentElement.style;
  const paintAmbience = (i, t) => {
    const a = AMBIENCE[i], b = AMBIENCE[Math.min(i + 1, AMBIENCE.length - 1)];
    root.setProperty('--amb-a', mixGlow(a.glow, b.glow, t));
    root.setProperty('--amb-b', mix(a.amb[0], b.amb[0], t));
    root.setProperty('--amb-c', mix(a.amb[1], b.amb[1], t));
    root.setProperty('--sec-accent', mix(a.acc, b.acc, t));
    root.setProperty('--sec-ink', mix(a.ink, b.ink, t));
  };
  const onScroll = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(measure);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  measure();
})();

// Cursor-follow 3D tilt on Home hero val-card (pointer devices only, one rect read per frame)
(function initCardTilt() {
  if (prefersReducedMotion() || !window.matchMedia('(hover: hover)').matches) return;
  let frame = 0, pending = null;
  const apply = () => {
    frame = 0;
    const p = pending;
    if (!p || !p.card.isConnected) return;
    const r = p.card.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const x = (p.px - r.left) / r.width - 0.5;
    const y = (p.py - r.top) / r.height - 0.5;
    p.card.style.setProperty('--mx', ((x + 0.5) * 100).toFixed(1) + '%');
    p.card.style.setProperty('--my', ((y + 0.5) * 100).toFixed(1) + '%');
    p.card.classList.add('is-tilting');
    p.card.style.transform = `perspective(900px) rotateX(${(-y * 4).toFixed(2)}deg) rotateY(${(x * 4).toFixed(2)}deg)`;
  };
  document.addEventListener('mousemove', (e) => {
    const card = e.target.closest('#view-home .val-card');
    if (!card) return;
    pending = { card, px: e.clientX, py: e.clientY };
    if (!frame) frame = requestAnimationFrame(apply);
  }, { passive: true });
  document.addEventListener('mouseout', (e) => {
    const card = e.target.closest('#view-home .val-card');
    if (card && !card.contains(e.relatedTarget)) {
      if (pending && pending.card === card) pending = null;
      card.classList.remove('is-tilting');
      card.style.transform = '';
    }
  });
})();

// Animation budget: looping decor idles off-screen / in a background tab (looks identical when visible)
(function initAnimBudget() {
  if (!('IntersectionObserver' in window)) return;
  // .hero-grad/.blob-* are gone — the masthead's pan now lives on .canopy, and
  // the gilded surfaces loop a gradient of their own.
  const SEL = '.canopy,.bg-pan,.grad-text,.gilt,.gilt-fill,.btn-shine,.float-slow,.rs-marquee-track,.rs-arrow-breathe,.rs-badge-bob,.rs-proto-step';
  const io = new IntersectionObserver((entries) => {
    entries.forEach(en => en.target.classList.toggle('anim-paused', !en.isIntersecting));
  }, { rootMargin: '150px' });
  const watch = () => document.querySelectorAll(SEL).forEach(el => {
    if (el.dataset.animWatched) return;
    el.dataset.animWatched = '1';
    io.observe(el);
  });
  window.watchAnimatedDecor = watch;
  watch();
  document.addEventListener('DOMContentLoaded', watch);
  window.addEventListener('load', watch);
  document.addEventListener('visibilitychange', () => {
    document.body.classList.toggle('anims-hidden', document.hidden);
  });
})();






/* ── The thread ────────────────────────────────────────────────────────────
   A ribbon of parallel strands of - = \ / + laid across the page in long
   passes that run out past one edge and back in at the other, working their
   way down the whole site. One woven cable, wrapped like a line of text.

   ── The path ──────────────────────────────────────────────────────────────
   A pass is a straight tilted run with a shallow wave on it, and pass n sits
   at a fixed pitch below pass n-1:

       screen x = local - OVER                 local runs 0..SPAN
       page   y = Y0 + PITCH*n
                + tilt(n) * (local - SPAN/2)   tilted about its own midpoint
                + a shallow wave

   Two things matter about `tilt`. It is signed, so a little over half the
   passes run downhill to the right and the rest run uphill — without that,
   every pass leans the same way and the page reads as a stack of parallel
   diagonals. And it varies *smoothly* with n (a sine over the pass index), so
   neighbouring passes stay near-parallel even as the tilt swings through zero.
   Tying pitch to tilt instead — chaining each pass onto the end of the last —
   was the obvious construction and the wrong one: a near-flat pass then leaves
   almost no pitch, and measured, two passes came within 1px of each other
   against a 208px-thick band. Holding pitch constant and letting the seam take
   up the difference keeps the closest approach at 284px, and the seam is off
   past the edge of the screen where nobody can see it.

   Nothing above involves time. The excursions off-screen are geometry, not
   animation; the cable holds still under the page as you scroll past it. What
   moves is which character sits at each fixed position: every mark wobbles its
   sampled tangent, so marks near a 45-degree boundary flip between - and \ and
   /, and a ripple of = and + travels along the cable. Measured at ~9% of marks
   changing per tick, with the mix landing near - 42%, \ 19%, / 17%, = 11%,
   + 11%.

   ── Where it is painted ───────────────────────────────────────────────────
     · #glyph-string — a band a little taller than the viewport, absolutely
       positioned in the document at z-index -1, re-anchored when scrolling
       nears its edge. Carries the ribbon over the ivory ground.
     · .glyph-veil — one per .canopy, appended as a child of the canopy.
       Carries the ribbon over the dark emerald bands.

   The veils exist because the canopies win the paint order no matter what:
   they sit at z-index -1 inside a section, and an opaque test fill on a
   body-level z-index -1 canvas is provably painted over by them. A canvas that
   is a *child* of the canopy cannot lose that fight, and it inherits the
   canopy's own mask, so the ribbon ends at the section edge on exactly the
   line the ground does — notched corners included. Each canvas draws only its
   own half, and with no fade left to cross they simply meet: the ink changes
   on the same row of pixels the ground changes on.

   ── Where the budget goes ─────────────────────────────────────────────────
     · Scrolling costs no JavaScript — the band lives in the document and the
       browser scrolls it natively.
     · The marks advance on a ~9fps tick, enough to read as flipping and a
       sixth the cost of doing it every frame. A full redraw measured 2.8ms for
       3522 marks (0.80us each, software raster), and a tick repaints only the
       strip actually on screen rather than the whole band.
     · Off-screen veils are skipped on the tick.
     · Marks sit on a fixed grid of (pass, local), never marched from a canvas
       edge, so a mark's position depends only on where it is in the cable.
       Re-anchoring cannot make the ribbon swim, and the band and the veils
       agree on every position without sharing any state.
     · One path sample per cell serves all eight strands: they are offsets of
       the same chord along its normal and share its tangent.
     · A pass is abandoned as soon as it runs off the right edge, so the
       off-screen part of every pass costs almost nothing.
     · 36 sprites (2 inks x 3 weights x 6 marks) cut once and blitted; fillText
       per mark would re-rasterise a glyph thousands of times.
     · prefers-reduced-motion drops the tick: the cable is then fully static and
       redraws only on re-anchor, resize, or a view switch. */
(function initGlyphString() {
  if (document.documentElement.classList.contains('lowfi')) return;
  const band = document.getElementById('glyph-string');
  if (!band || !band.getContext) return;
  const bandCtx = band.getContext('2d');
  if (!bandCtx) return;

  /* 0-3 is the tangent direction, read off the chord angle: flat, leaning
     right, upright, leaning left. 4 and 5 are the accent marks. */
  const GLYPHS = ['-', '\\', '|', '/', '=', '+'];

  /* Two inks, because the ribbon crosses both grounds the page uses — warm
     off-white over the emerald canopies, a burnt umber over the ivory. The
     ivory ground runs gold through the middle sections, and a desaturated
     forest sank into it; the brown is drawn from Egyptian Earth shaded down,
     so it stays a warm sibling of the ground rather than a stain on it.
     Dark-on-light reads heavier than light-on-dark at equal alpha, so the two
     ramps are deliberately not the same numbers. */
  const INK = [
    { rgb: '246,240,220', a: [0.13, 0.26, 0.42] },   // 0 · on the canopies
    { rgb: '124,66,26',   a: [0.16, 0.30, 0.48] }    // 1 · on the ivory ground
  ];

  const TAU  = Math.PI * 2;
  const QUAD = Math.PI / 4;
  const MARGIN = 320;     // band overhang past the viewport, top and bottom
  const Y0     = 90;      // where the cable enters the page
  const OVER   = 0.18;    // overhang each side, as a fraction of viewport width

  const TILT_AMP = 0.20;  // how steeply a pass can lean, either way
  const TILT_K   = 0.62;  // how fast the lean swings from pass to pass
  const WAVE     = 0.020; // shallow undulation on a pass, as a fraction of SPAN
  const WOB      = 0.55;  // how far a mark's sampled angle strays from the path

  /* ── Width tiers ──────────────────────────────────────────────────────
     The cable is (COUNT-1)*gap thick, but the room it has to sit in is
     pitch = span * PITCH_F, and span tracks the viewport. Held at the
     desktop numbers those two converge as the screen narrows: at 390px the
     passes end up 127px apart carrying a 126px cable — 1px of clearance
     against a tilt swing of +/-64px, so consecutive passes run through each
     other and the ribbon collapses into a solid field of characters. The
     cable also takes 32% of the viewport width there, against 12.6% on a
     desktop.

     So each tier scales the cable down *and* opens the pitch, holding the
     two ratios the desktop look is actually built on: gap ~= the glyph box
     (which is what keeps a strand a legible run of marks instead of a
     halftone), and cable thickness ~= 13% of viewport width.

       tier             COUNT  gap  size  cable      clearance
       phone   < 640       5    14     9   56px 14%    167px
       tablet  < 1024      6    19    12   95px 12%    239px
       desktop >= 1024     8    26    16  182px 13%    288px

     The desktop row is the original geometry, unchanged. */
  const WEIGHT_TIERS = {
    5: [0, 1, 2, 1, 0],
    6: [0, 1, 2, 2, 1, 0],
    8: [0, 1, 2, 2, 2, 2, 1, 0]   // bright core, soft edges — the original
  };

  /* Brightness across the ribbon: bright core, soft edges — what makes the
     strands read as one cable with a lit centre rather than N equally
     weighted lines. Indexed by strand. Set with the rest of the tier by
     layout(). */
  let STEP = 26, COUNT = 8, PITCH_F = 0.24, WEIGHT = WEIGHT_TIERS[8];

  let dpr = 1, W = 0, vh = 0, bandH = 0, span = 0, over = 0, pitch = 0, kw = 0;
  let size = 16, spacing = 18, gap = 26, box = 26, half = 13, boxDev = 26;
  let sprites = [];
  let veils = [];                     // { canvas, ctx, top, w, h }
  let dark = [];                      // dark bands, document coords
  let anchor = -1e9, maxAnchor = 0, sig = '';
  let raf = 0, running = true, reduced = false, force = false;
  let lastTick = -1e9;
  const born = performance.now();
  const TICK = 110;                   // ms between mark advances

  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  reduced = mq.matches;
  if (mq.addEventListener) mq.addEventListener('change', (e) => { reduced = e.matches; });

  function buildSprites() {
    box  = Math.round(size * 1.6);
    half = box / 2;
    const px = Math.round(box * dpr);
    boxDev = px;
    sprites = [];
    for (let k = 0; k < INK.length; k++) {
      for (let l = 0; l < 3; l++) {
        for (let g = 0; g < GLYPHS.length; g++) {
          const s = document.createElement('canvas');
          s.width = s.height = px;
          const c = s.getContext('2d');
          c.scale(dpr, dpr);
          c.font = '600 ' + size + 'px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.fillStyle = 'rgba(' + INK[k].rgb + ',' + INK[k].a[l] + ')';
          c.fillText(GLYPHS[g], half, half);
          sprites.push(s);
        }
      }
    }
  }

  const sprite = (ink, lvl, g) => sprites[(ink * 3 + lvl) * 6 + g];

  const tiltOf = (n) => TILT_AMP * Math.sin(n * TILT_K + 1.3);
  /* Tilted about the pass midpoint, so changing the tilt pivots a pass rather
     than sliding it into its neighbour. */
  function passY(n, l, m, ph) {
    return Y0 + pitch * n + m * (l - span * 0.5) + span * WAVE * Math.sin(l * kw + ph);
  }

  function syncVeils() {
    const scrollY = window.scrollY || window.pageYOffset || 0;
    veils = [];
    dark = [];
    document.querySelectorAll('.canopy').forEach((el) => {
      let cv = el.querySelector('canvas.glyph-veil');
      if (!cv) {
        cv = document.createElement('canvas');
        cv.className = 'glyph-veil';
        cv.setAttribute('aria-hidden', 'true');
        el.appendChild(cv);
      }
      const r = el.getBoundingClientRect();
      if (r.height < 1 || r.width < 1) { cv.width = cv.height = 0; return; }
      /* The ground no longer fades at either end, so neither does the ink:
         the ribbon changes colour on the same single row of pixels the
         ground does. The fade fields are kept at 0 rather than removed so
         darkness() stays one shape of record. */
      dark.push({
        top: r.top + scrollY,
        bot: r.bottom + scrollY,
        fadeIn:  0,
        fadeOut: 0
      });
      const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      veils.push({ canvas: cv, ctx: cv.getContext('2d'), top: r.top + scrollY, w: r.width, h: r.height });
    });
  }

  /* 0 over the ivory, 1 over a canopy. The canopies have hard edges, so this
     is a straight switch — the ramp is kept for the case of a fade coming
     back, and costs one branch that is never taken. */
  function darkness(y) {
    for (let i = 0; i < dark.length; i++) {
      const b = dark[i];
      if (y < b.top || y > b.bot) continue;
      if (b.fadeIn  && y < b.top + b.fadeIn)  return (y - b.top) / b.fadeIn;
      if (b.fadeOut && y > b.bot - b.fadeOut) return (b.bot - y) / b.fadeOut;
      return 1;
    }
    return 0;
  }

  /* Draws into ctx, whose top edge is at document y `originY`, every mark
     landing in [yTop, yBot). `wantDark` says whether this is the dark-ground
     surface, which decides the cross-fade weight and which marks are skipped. */
  function paint(ctx, originY, w, h, yTop, yBot, ink, wantDark, t) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    /* Clear and repaint only the y-window asked for. On a tick that window is
       just what is on screen — 900px of a 1540px band — and the margins keep
       marks from a slightly older tick until the next re-anchor. Positions are
       identical either way, so a strip one tick behind is invisible. */
    const pad = box;
    const cy0 = Math.max(0, Math.floor((yTop - pad - originY) * dpr));
    const cy1 = Math.min(ctx.canvas.height, Math.ceil((yBot + pad - originY) * dpr));
    if (cy1 <= cy0) return;
    ctx.clearRect(0, cy0, ctx.canvas.width, cy1 - cy0);

    const mid   = (COUNT - 1) / 2;
    const bd2   = boxDev >> 1;
    const reach = half + gap * COUNT;
    /* How far a pass can stray from its own centre line — half its tilt across
       the span, plus the wave, plus the ribbon's own half-width. */
    const swing = TILT_AMP * span * 0.5 + span * WAVE + reach;
    const n0 = Math.max(0, Math.floor((yTop - Y0 - swing) / pitch));
    const n1 = Math.ceil((yBot - Y0 + swing) / pitch);

    for (let n = n0; n <= n1; n++) {
      const m  = tiltOf(n);
      const ph = n * 2.1;
      let ya = passY(n, 0, m, ph);

      for (let l = 0; l < span; l += STEP) {
        const lb = Math.min(l + STEP, span);
        const xa = l - over, xb = lb - over;
        const yb = passY(n, lb, m, ph);

        /* x only grows along a pass, so once it is past the right edge the
           rest of the pass is too. */
        if (xa > w + reach) break;
        if (xb < -reach ||
            (ya < yTop - reach && yb < yTop - reach) ||
            (ya > yBot + reach && yb > yBot + reach)) { ya = yb; continue; }

        const dx = xb - xa, dy = yb - ya;
        const len = Math.sqrt(dx * dx + dy * dy);
        const cnt = Math.max(1, Math.round(len / spacing));
        const ang = Math.atan2(dy, dx);
        /* Unit normal to the chord — the offsets that turn one path into eight
           parallel strands. Falls out of `len`, so it costs nothing extra. */
        const nx = -dy / len, ny = dx / len;
        const u  = n * span + l;

        for (let i = 0; i < cnt; i++) {
          const f  = (i + 0.5) / cnt;
          const bx = xa + dx * f;
          const by = ya + dy * f;

          for (let s = 0; s < COUNT; s++) {
            const k = (s - mid) * gap;
            const x = bx + k * nx;
            if (x < -half || x > w + half) continue;
            const yd = by + k * ny;
            if (yd < yTop - half || yd > yBot + half) continue;

            const d = darkness(yd);
            const weight = wantDark ? d : 1 - d;
            if (weight < 0.015) continue;

            /* The chord's own angle, nudged by a slow travelling wobble. Offset
               per strand so the eight do not all turn over at the same moment,
               and large enough that marks cross the 45-degree bins often —
               at 0.30 the mix was 62% dashes, which read as a ruled line. */
            const wob = WOB * Math.sin(u * 0.010 + s * 0.9 - t * 1.6);
            let g = Math.round((ang + wob) / QUAD) & 3;

            /* Accents keyed off u rather than the strand, so they run *across*
               the ribbon and read as bands on a cable; the second term is what
               travels them along it. */
            const acc = Math.sin(u * 0.0042 + 1.1) + 0.5 * Math.sin(u * 0.020 - t * 1.3);
            if (acc > 1.05) g = 4;
            else if (acc < -1.05) g = 5;

            let lvl = WEIGHT[s];
            if (lvl === 2 && Math.sin(u * 0.0026 + t * 0.5) < -0.5) lvl = 1;

            const px = Math.round(x * dpr) - bd2;
            const py = Math.round((yd - originY) * dpr) - bd2;
            if (weight < 0.985) {
              ctx.globalAlpha = weight;
              ctx.drawImage(sprite(ink, lvl, g), px, py);
              ctx.globalAlpha = 1;
            } else {
              ctx.drawImage(sprite(ink, lvl, g), px, py);
            }
          }
        }
        ya = yb;
      }
    }
  }

  /* `full` repaints every surface end to end — used whenever geometry moved.
     A plain tick repaints only the strip in front of the reader. */
  function drawAll(t, full) {
    const sy = window.scrollY || window.pageYOffset || 0;
    const vTop = sy - 40, vBot = sy + vh + 40;

    const bT = full ? anchor : Math.max(anchor, vTop);
    const bB = full ? anchor + bandH : Math.min(anchor + bandH, vBot);
    if (bB > bT) paint(bandCtx, anchor, W, bandH, bT, bB, 1, false, t);

    for (let i = 0; i < veils.length; i++) {
      const v = veils[i];
      const vT = full ? v.top : Math.max(v.top, vTop);
      const vB = full ? v.top + v.h : Math.min(v.top + v.h, vBot);
      /* Scrolled past: hand the backing store back rather than hold a canvas
         the size of the canopy for a band nobody can see. A canopy-width
         veil is megabytes, and it is rebuilt below in one assignment on the
         first frame it is wanted again. */
      if (vB <= vT) {
        if (v.canvas.width) { v.canvas.width = v.canvas.height = 0; }
        continue;
      }
      if (!v.canvas.width) {
        v.canvas.width  = Math.round(v.w * dpr);
        v.canvas.height = Math.round(v.h * dpr);
      }
      paint(v.ctx, v.top, v.w, v.h, vT, vB, 0, true, t);
    }
  }

  /* An absolutely positioned band counts toward the document's scrollable
     height, so it is clamped inside it — otherwise parking it past the last
     section would grow the page, which would let it move down again. */
  function reanchor(scrollY) {
    maxAnchor = Math.max(0, document.documentElement.scrollHeight - bandH);
    anchor = Math.max(0, Math.min(Math.round(scrollY - MARGIN), maxAnchor));
    band.style.top = anchor + 'px';
  }

  function layout() {
    const w = window.innerWidth, h = window.innerHeight;
    if (w < 2 || h < 2) return false;
    /* 1.5x rather than 2x: a decorative layer at a quarter opacity over large
       surfaces — the backing stores are what to spend less on. */
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    W = w; vh = h;

    /* Tier before geometry: pitch reads PITCH_F and buildSprites() reads
       size. See the tier table above for why each row is what it is. */
    if (w < 640) {
      COUNT = 5; gap = 14; size = 9;  spacing = 10; STEP = 18; PITCH_F = 0.42;
    } else if (w < 1024) {
      COUNT = 6; gap = 19; size = 12; spacing = 13; STEP = 22; PITCH_F = 0.32;
    } else {
      COUNT = 8; gap = 26; size = 16; spacing = 18; STEP = 26; PITCH_F = 0.24;
    }
    WEIGHT = WEIGHT_TIERS[COUNT];

    over  = Math.round(W * OVER);
    span  = W + over * 2;
    pitch = span * PITCH_F;
    kw    = TAU / (span * 0.55);
    bandH = vh + MARGIN * 2;
    band.style.height = bandH + 'px';
    band.width  = Math.round(W * dpr);
    band.height = Math.round(bandH * dpr);
    buildSprites();
    anchor = -1e9;
    return true;
  }

  /* Cheap signature of everything the ribbon's geometry depends on. Catches a
     view switch, a section expanding, fonts landing — anything that moves the
     canopies or changes the page height — without watching for each case. */
  function signature() {
    const docH = document.documentElement.scrollHeight;
    maxAnchor = Math.max(0, docH - bandH);
    let s = window.innerWidth + 'x' + window.innerHeight + ':' + docH;
    document.querySelectorAll('.canopy').forEach((el) => {
      const r = el.getBoundingClientRect();
      s += '|' + Math.round(r.top + (window.scrollY || 0)) + ',' + Math.round(r.height);
    });
    return s;
  }

  let checkAt = 0;

  function frame(ts) {
    /* The ribbon is a scroll instrument: its marks advance only while the
       page is actually moving under them, and the chain ends the moment
       scrolling stops rather than running on for as long as somebody is at
       the machine. A cable that holds still when the page holds still is
       also the honest reading of it — it is drawn as something the page
       moves past, not something with a life of its own.

       `force` is the single pass owed to geometry that changed without
       anyone scrolling: a resize, a view switch, the fonts landing, coming
       back to the tab. Without it those would leave the band stale until
       the next scroll. */
    const moving = Activity.scrolling();
    if (!running || (!moving && !force)) { raf = 0; return; }
    raf = requestAnimationFrame(frame);
    const scrollY = window.scrollY || window.pageYOffset || 0;
    /* Re-anchor before the viewport reaches the band edge, so the ribbon is
       never missing from a strip of screen — but only when the band still has
       somewhere to go. The clamps matter: at the top of the page the anchor is
       pinned at 0, so a naive `scrollY - 80 < anchor` is true forever and every
       single frame becomes a full redraw. Measured, that was 100k blits in 1.6s
       of sitting still at the top, against about 8k for the ticks alone. */
    let dirty = force ||
                (anchor > 0 && scrollY - 80 < anchor) ||
                (anchor < maxAnchor && scrollY + vh + 80 > anchor + bandH);
    force = false;

    /* The rest changes rarely and without an event worth binding, so it is
       polled a few times a second instead. */
    if (ts - checkAt > 320) {
      checkAt = ts;
      const s = signature();
      if (s !== sig) { sig = s; dirty = true; }
    }

    const due = !reduced && ts - lastTick >= TICK;
    if (!dirty && !due) return;
    if (due) lastTick = ts;
    /* A plain tick changes no geometry, so it skips the measuring passes. */
    if (dirty) { reanchor(scrollY); syncVeils(); }
    drawAll(reduced ? 0 : (ts - born) / 1000, dirty);
  }

  layout();

  let rt = 0;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { layout(); sig = ''; wake(); }, 140);
  });

  /* The sprites bake whatever font resolved when they were cut, so recut once
     JetBrains Mono lands and force a repaint. */
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => { buildSprites(); anchor = -1e9; wake(); }).catch(() => {});
  }

  /* wake() is for geometry: it owes the band one drawn pass. Scrolling
     starting just needs the chain running — frame() sees `moving` for
     itself and keeps going until the page stops. */
  function wake() { force = true; if (!raf && running) raf = requestAnimationFrame(frame); }
  /* Anything that moves the canopies without scrolling the page asks for a
     pass through here — see nav(). */
  window.glyphRepaint = wake;
  Activity.onScrollStart(() => { if (!raf && running) raf = requestAnimationFrame(frame); });

  document.addEventListener('visibilitychange', () => {
    running = !document.hidden;
    if (running) { anchor = -1e9; wake(); }
    else {
      /* Backgrounded: drop every pixel the ribbon is holding. The band alone
         is a viewport-and-a-bit of canvas. anchor is reset above on the way
         back, which forces the full redraw that rebuilds them. */
      band.width = band.height = 0;
      for (let i = 0; i < veils.length; i++) {
        if (veils[i].canvas.width) { veils[i].canvas.width = veils[i].canvas.height = 0; }
      }
    }
  });

  wake();
})();

/* ── 8d. Select fields ───────────────────────────────────────────────────
   A native <select>'s option list is browser chrome: it is drawn outside the
   document, so nothing on this page reaches it. It cannot be given the page's
   type, its ivory, its radii or its focus ring, and the OS puts its own arrow
   back over the custom pointer every time one opens. This replaces the list
   with page elements, which fixes all of that at once.

   ── It is an enhancement, not a rewrite of the markup ──────────────────────
   Every <select> stays exactly where it is in the HTML and stays the value of
   record. It is hidden, wrapped, and given a button and a listbox drawn
   beside it; choosing an option writes back to the select and dispatches a
   real `change`, so the inline onchange attributes, updateModels(), the
   quote's val() reads and the contact form all carry on addressing the
   element they always did and never learn any of this happened. Options
   rebuilt from JS — #sel-model is refilled on every brand change — are picked
   up by a MutationObserver, so nothing has to call in here to say so.

   ── Two shapes, one component ──────────────────────────────────────────────
   On a mouse it is a popover under the field, flipping above when the room
   below runs out. On a phone — narrow, or any coarse pointer — it is a bottom
   sheet over a scrim, with the field's own label at the top and rows at a
   thumb-sized 3rem, because a popover anchored to a field halfway up a small
   screen is a worse thing than what it replaced.

   ── Keyboard and assistive tech ────────────────────────────────────────────
   The button is a combobox and the list a listbox, wired with aria-expanded,
   aria-selected and aria-activedescendant. Focus never leaves the button, so
   there is no trap to escape from. Up/Down/Home/End move, Enter and Space
   commit, Escape closes, Tab leaves without committing, and typing jumps to a
   matching option the way the native control does. The hidden select keeps
   the field working for form submission and autofill. */
(function initSelects() {
  const OPEN_H  = 288;   // px of popover before it scrolls, on a mouse
  const TYPE_MS = 700;   // ms a type-ahead buffer survives

  /* Decided per open, not once: a tablet can be rotated and a window can be
     dragged between screens with different pointers. */
  const isSheet = () =>
    window.matchMedia('(max-width: 639px), (pointer: coarse)').matches;

  let uid = 0, live = null;   // the one open widget, if any

  const veil = document.createElement('div');
  veil.className = 'xsel-veil';
  veil.hidden = true;
  document.body.appendChild(veil);

  /* The label to announce. Most fields here label by proximity rather than
     `for`, and the year/month pair shares one label between them, so the
     placeholder option is the last resort — it always reads sensibly
     ("(Choose Brand)", "(Year)"). */
  function labelText(sel, wrap) {
    if (sel.id) {
      const l = document.querySelector('label[for="' + sel.id + '"]');
      if (l) return l.textContent.trim();
    }
    const placeholder = sel.options.length ? sel.options[0].textContent.trim() : 'Select';
    let p = wrap.previousElementSibling;
    if (p && p.tagName === 'LABEL') return p.textContent.trim();
    /* A label one level up belongs to this field only if this field is the
       only one under it. The purchase date is two selects beneath one label,
       and "(Year)" and "(Month)" say far more there than repeating it. */
    p = wrap.parentNode && wrap.parentNode.previousElementSibling;
    if (p && p.tagName === 'LABEL') {
      const kin = wrap.parentNode.querySelectorAll('select').length;
      return kin > 1 ? placeholder : p.textContent.trim();
    }
    return placeholder;
  }

  function enhance(sel) {
    if (sel.dataset.xsel) return;
    sel.dataset.xsel = '1';
    const id = 'xsel' + (++uid);

    const wrap = document.createElement('div');
    wrap.className = 'xsel';
    sel.parentNode.insertBefore(wrap, sel);
    wrap.appendChild(sel);

    /* The button inherits the select's own utility classes, so each field
       keeps the size, radius, ground and focus ring it was written with —
       including the contact form's, which is styled for a dark panel. */
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'xsel-btn ' + sel.className;
    btn.id = id + '-btn';
    btn.setAttribute('role', 'combobox');
    btn.setAttribute('aria-haspopup', 'listbox');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', id + '-list');
    const val = document.createElement('span');
    val.className = 'xsel-val';
    const caret = document.createElement('i');
    caret.className = 'xsel-caret fa-solid fa-chevron-down';
    caret.setAttribute('aria-hidden', 'true');
    btn.appendChild(val);
    btn.appendChild(caret);
    wrap.appendChild(btn);

    const name = labelText(sel, wrap);
    btn.setAttribute('aria-label', name);

    sel.classList.add('xsel-native');
    sel.setAttribute('tabindex', '-1');
    sel.setAttribute('aria-hidden', 'true');

    const pop = document.createElement('div');
    pop.className = 'xsel-pop';
    pop.id = id + '-list';
    pop.setAttribute('role', 'listbox');
    pop.setAttribute('aria-label', name);
    pop.hidden = true;
    const head = document.createElement('p');
    head.className = 'xsel-head';
    head.textContent = name;
    const list = document.createElement('div');
    list.className = 'xsel-list';
    pop.appendChild(head);
    pop.appendChild(list);
    document.body.appendChild(pop);

    let items = [], active = -1, typed = '', typeAt = 0;

    function build() {
      list.textContent = '';
      items = [];
      for (let i = 0; i < sel.options.length; i++) {
        const o = sel.options[i];
        const it = document.createElement('div');
        it.className = 'xsel-opt' + (o.disabled ? ' is-off' : '');
        it.id = id + '-o' + i;
        it.setAttribute('role', 'option');
        it.textContent = o.textContent;
        if (o.disabled) it.setAttribute('aria-disabled', 'true');
        list.appendChild(it);
        items.push(it);
      }
      sync();
    }

    /* The one direction that matters: the select is read, never guessed at.
       Anything that changes it — a click here, updateModels(), a plain
       assignment elsewhere — shows up the next time this runs. */
    function sync() {
      const i = sel.selectedIndex;
      const o = i >= 0 ? sel.options[i] : null;
      val.textContent = o ? o.textContent : '';
      val.classList.toggle('is-empty', !o || !o.value);
      for (let k = 0; k < items.length; k++) {
        items[k].setAttribute('aria-selected', k === i ? 'true' : 'false');
      }
    }

    function setActive(i, scroll) {
      if (i < 0 || i >= items.length) return;
      if (active >= 0 && items[active]) items[active].classList.remove('is-on');
      active = i;
      items[i].classList.add('is-on');
      btn.setAttribute('aria-activedescendant', items[i].id);
      if (scroll) items[i].scrollIntoView({ block: 'nearest' });
    }

    function step(from, dir) {
      for (let i = from + dir; i >= 0 && i < items.length; i += dir) {
        if (!sel.options[i].disabled) return i;
      }
      return -1;
    }

    function place() {
      const r = btn.getBoundingClientRect();
      pop.style.maxHeight = '';
      pop.style.minWidth = Math.round(r.width) + 'px';
      const w = pop.offsetWidth;
      pop.style.left = Math.round(
        Math.max(8, Math.min(r.left, window.innerWidth - 8 - w))) + 'px';
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      const want  = Math.min(pop.scrollHeight, OPEN_H);
      /* Below unless it does not fit and there is more room above — the flip
         is a fallback, not a preference, so fields near the fold stay
         predictable. */
      if (want > below && above > below) {
        pop.style.maxHeight = Math.min(want, above) + 'px';
        pop.style.top = Math.round(r.top - Math.min(want, above) - 6) + 'px';
      } else {
        pop.style.maxHeight = Math.min(want, below) + 'px';
        pop.style.top = Math.round(r.bottom + 6) + 'px';
      }
    }

    function open() {
      if (live === api) return;
      if (live) live.close();
      live = api;

      const sheet = isSheet();
      pop.classList.toggle('is-sheet', sheet);
      pop.hidden = false;
      if (sheet) {
        pop.style.cssText = '';           // the sheet is placed entirely in CSS
        veil.hidden = false;
        document.body.classList.add('xsel-locked');
      } else {
        place();
      }
      requestAnimationFrame(function () {
        if (live === api) pop.classList.add('is-open');
      });
      btn.setAttribute('aria-expanded', 'true');

      const start = sel.selectedIndex >= 0 && !sel.options[sel.selectedIndex].disabled
        ? sel.selectedIndex : step(-1, 1);
      if (start >= 0) setActive(start, true);
    }

    function close(refocus) {
      if (live !== api) return;
      live = null;
      pop.classList.remove('is-open');
      pop.hidden = true;
      veil.hidden = true;
      document.body.classList.remove('xsel-locked');
      btn.setAttribute('aria-expanded', 'false');
      btn.removeAttribute('aria-activedescendant');
      if (refocus) btn.focus();
    }

    function pick(i) {
      if (i < 0 || i >= sel.options.length || sel.options[i].disabled) return;
      const changed = sel.selectedIndex !== i;
      sel.selectedIndex = i;
      sync();
      close(true);
      /* A real, bubbling change: the inline onchange attributes on these
         fields are listening for exactly this and cannot tell the difference
         from a native one. */
      if (changed) sel.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function typeahead(ch) {
      const now = Date.now();
      typed = (now - typeAt > TYPE_MS ? '' : typed) + ch.toLowerCase();
      typeAt = now;
      /* One character starts from the option after the active one, so
         pressing the same letter cycles; more than one refines in place, so
         "sam" does not walk off the Samsung it just found. */
      const from = (active < 0 ? 0 : active) + (typed.length > 1 ? 0 : 1);
      for (let n = 0; n < items.length; n++) {
        const i = (from + n + items.length) % items.length;
        if (sel.options[i].disabled) continue;
        if (sel.options[i].textContent.trim().toLowerCase().indexOf(typed) === 0) {
          setActive(i, true);
          return;
        }
      }
    }

    btn.addEventListener('click', () => { live === api ? close(false) : open(); });

    btn.addEventListener('keydown', e => {
      const k = e.key;
      if (live !== api) {
        if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ' || k === 'Spacebar') {
          e.preventDefault(); open();
        } else if (k.length === 1) {
          open(); typeahead(k);
        }
        return;
      }
      if (k === 'Escape')            { e.preventDefault(); close(true); }
      else if (k === 'Tab')          { close(false); }
      else if (k === 'Enter' || k === ' ' || k === 'Spacebar') { e.preventDefault(); pick(active); }
      else if (k === 'ArrowDown')    { e.preventDefault(); const i = step(active, 1);  if (i >= 0) setActive(i, true); }
      else if (k === 'ArrowUp')      { e.preventDefault(); const i = step(active, -1); if (i >= 0) setActive(i, true); }
      else if (k === 'Home')         { e.preventDefault(); const i = step(-1, 1); if (i >= 0) setActive(i, true); }
      else if (k === 'End')          { e.preventDefault(); const i = step(items.length, -1); if (i >= 0) setActive(i, true); }
      else if (k.length === 1)       { typeahead(k); }
    });

    /* Delegated, so a rebuilt list needs no handlers re-attached. */
    list.addEventListener('click', e => {
      const it = e.target.closest('.xsel-opt');
      if (it) pick(items.indexOf(it));
    });
    list.addEventListener('pointermove', e => {
      const it = e.target.closest('.xsel-opt');
      if (it && !it.classList.contains('is-off')) setActive(items.indexOf(it), false);
    }, { passive: true });

    /* #sel-model is refilled every time the brand changes, and the year and
       month lists could be too. Watching the select means none of that code
       has to know this component exists. */
    new MutationObserver(build).observe(sel, { childList: true, subtree: true });
    sel.addEventListener('change', sync);

    const api = { close: close, place: place, sheet: () => pop.classList.contains('is-sheet') };
    pop.__xsel = api; btn.__xsel = api;
    build();
  }

  /* One listener for every widget rather than one each. A press inside the
     button or its list is that widget's business; anywhere else closes. */
  document.addEventListener('pointerdown', e => {
    if (!live) return;
    if (!e.target || !e.target.closest) return;
    if (e.target.closest('.xsel-pop') || e.target.closest('.xsel-btn')) return;
    live.close(false);
  }, true);
  veil.addEventListener('click', () => { if (live) live.close(false); });

  /* The popover is anchored to a field that scrolls; the sheet is not, and
     the page under it is locked anyway. */
  window.addEventListener('scroll', () => {
    if (live && !live.sheet()) live.place();
  }, { passive: true });
  window.addEventListener('resize', () => { if (live) live.close(false); });

  document.querySelectorAll('select').forEach(enhance);
})();

/* ── The cursor grid ────────────────────────────────────────────────────────
   An imaginary dot matrix laid over the page. Nothing of it is drawn: the
   lattice is a rule about where a dot *would* be, and the pointer is the only
   thing that ever lights any of them. A dot too faint to read is not drawn at
   all, so the grid has no resting state to see.

   ── The ramp ───────────────────────────────────────────────────────────────
   Brightness is a function of one thing: how far the dot is from the pointer.
   Nearest is the strongest ink, all but opaque; each step out is weaker,
   thinner and smaller, and by the outer radius there is nothing left. The
   dots do not animate — they do not pulse, flicker or ease. A dot's colour
   depends on where the pointer is and on nothing else, so the only thing that
   ever moves on the page is the pointer itself.

   Inside INNER there is nothing at all, which is the hole the pointer's own
   brown disc sits in. Without it the pointer would sit in the darkest part of
   the ramp with dots showing through and around it.

   ── Two grounds, two ramps ─────────────────────────────────────────────────
   Brown ink is only brown against the ivory. On the emerald canopies the dark
   end of the ramp is the same value as the ground and vanishes, so the dark
   grounds get their own ramp, running the other way: near-white khaki at the
   pointer, thinning to a brown that dies into the green. Both read as ink
   that is strongest under the cursor and gone by the rim, which is the point;
   only the direction of the value flips.

   ── One canvas per ground ──────────────────────────────────────────────────
   Which ramp a dot gets is not decided in JS. There is a canvas for the ivory
   fixed to the viewport, and one more inside each .canopy — and a canopy is a
   stacking context that paints its background under its own children, so the
   canopy's canvas lands on top of the green while the ivory's canvas is
   hidden behind it. Each ground therefore shows exactly its own ramp, the
   seam between them falls on the canopy's own mask (notched corners
   included), and nothing has to know where the boundary is.

   This is the same move #glyph-string makes, and for the same reason: a
   negative z-index layer at body level cannot get above the canopies, because
   .view.on carries a transform and so traps everything inside it — the ivory
   canvas is behind the whole view, not merely behind its text.

   ── The lattice is fixed, the light is not ─────────────────────────────────
   The dots belong to the page, not to the cursor: their positions are whole
   multiples of GRID in viewport space, so moving the mouse lights different
   dots rather than dragging the same ones along. This is the whole reason it
   reads as a matrix being revealed instead of a sprite being moved, and it is
   why a canvas is repositioned only in the same breath as it is redrawn — a
   transform applied on its own would carry the lattice with it. Every canvas
   works from the same viewport-space lattice, so the dots line up across a
   seam without either side knowing about the other.

   ── Where the budget goes ──────────────────────────────────────────────────
     · There is no loop. A move schedules one frame, that frame draws, and
       that is the end of it: a still pointer costs nothing, with no timer
       running and no rAF pending.
     · ~90 dots per canvas, blitted from 6 pre-cut sprites per ramp. No arcs,
       no gradients, no per-dot state — distance in, sprite out.
     · A canopy canvas is only drawn while the pool actually overlaps it, and
       cleared once as it leaves, so most of the page costs one canvas.
     · Canopy rectangles are cached and re-read at most once a frame, and only
       after a scroll or a resize says they moved.
     · Pointer devices only, and off under prefers-reduced-motion — the same
       gate the card tilt uses. */
(function initCursorGrid() {
  if (prefersReducedMotion()) return;
  if (document.documentElement.classList.contains('lowfi')) return;
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;

  /* Six steps out from the pointer, strongest first. Colour, alpha and radius
     all move together: a ramp that only faded would read as one dot at six
     strengths, where this reads as ink thinning out.

     On the ivory the middle of the ramp is --earth, the same brown the
     pointer disc is drawn in. On the green it is the khaki the canopy already
     gilds itself with, so neither ramp introduces a colour the page does not
     already use. */
  const INK_LIGHT = [
    { c: '92,46,16',    a: 0.88, r: 2.10 },   // deep espresso, at the hole
    { c: '122,63,23',   a: 0.72, r: 1.85 },
    { c: '154,84,35',   a: 0.56, r: 1.60 },
    { c: '184,104,48',  a: 0.42, r: 1.35 },   // --earth
    { c: '201,138,82',  a: 0.28, r: 1.10 },
    { c: '214,168,120', a: 0.16, r: 0.85 }    // last thing before nothing
  ];
  const INK_DARK = [
    { c: '250,240,214', a: 0.82, r: 2.10 },   // near-white khaki, at the hole
    { c: '248,215,148', a: 0.66, r: 1.85 },   // --khaki
    { c: '226,176,106', a: 0.52, r: 1.60 },
    { c: '201,138,82',  a: 0.40, r: 1.35 },
    { c: '176,110,62',  a: 0.28, r: 1.10 },
    { c: '150,90,48',   a: 0.17, r: 0.85 }    // dies into the green
  ];

  const R     = 88;   // outer edge of the pool — past this nothing is lit
  const INNER = 22;   // the hole the pointer sits in; nothing inside it.
                      // Clears the pointer disc at its widest: 26px across,
                      // scaled to 1.55 over a control, so 20px of radius.
  const GRID  = 16;   // lattice pitch, viewport px
  const HALF  = 94;   // half the canvas box: R plus room for the last sprite
  const SPAN  = HALF * 2;
  const IDLE  = 1700; // ms of stillness before the pool fades out
  const REACH = R - INNER;

  /* One ground per canvas. The first is the page itself; the rest are the
     dark canopies, each holding its own canvas so the canopy's mask and
     overflow clip the pool to the ground it belongs to. */
  const grounds = [];

  function addGround(host, ink, fixed) {
    const cv = document.createElement('canvas');
    cv.className = fixed ? 'cursor-grid' : 'cursor-grid cursor-grid-veil';
    cv.setAttribute('aria-hidden', 'true');
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    host.appendChild(cv);
    grounds.push({ el: cv, ctx: ctx, ink: ink, host: fixed ? null : host,
                   view: fixed ? null : host.closest('.view'),
                   sprites: [], drew: false, freed: false });
  }

  addGround(document.body, INK_LIGHT, true);
  document.querySelectorAll('.canopy').forEach(function (c) {
    addGround(c, INK_DARK, false);
  });
  if (!grounds.length) return;

  let dpr = 0, box = 8, half = 4;

  /* Sizing is split out from sprite building because a ground whose backing
     store has been released needs one back before it can be drawn into
     again — see release(). Setting width/height also clears the canvas, so
     `drew` resets with it. */
  function sizeGround(g) {
    g.el.style.width  = SPAN + 'px';
    g.el.style.height = SPAN + 'px';
    g.el.width  = Math.round(SPAN * dpr);
    g.el.height = Math.round(SPAN * dpr);
    g.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.drew = false;
    g.freed = false;
  }

  /* Drop a ground's pixels rather than merely clearing them. A 188px box at
     dpr 2 is ~566KB of backing store, and a veil sitting in a view nobody is
     looking at — or under an opaque dialog — has no reason to hold one.
     Zeroing the canvas frees it; sizeGround() hands it back on the first
     frame the ground is actually wanted again. The sprites are separate
     little canvases and stay valid throughout, so coming back is cheap. */
  function release(g) {
    if (g.freed) return;
    g.el.width = g.el.height = 0;
    g.drew = false;
    g.freed = true;
  }

  function buildSprites() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    grounds.forEach(function (g) {
      sizeGround(g);
      g.sprites = g.ink.map(function (step) {
        const s = document.createElement('canvas');
        s.width = s.height = Math.round(box * dpr);
        const c = s.getContext('2d');
        c.scale(dpr, dpr);
        c.fillStyle = 'rgba(' + step.c + ',' + step.a + ')';
        c.beginPath();
        c.arc(half, half, step.r, 0, Math.PI * 2);
        c.fill();
        return s;
      });
    });
  }

  /* ox, oy are the canvas's top-left in viewport px and are whole numbers, so
     a lattice point at i*GRID lands on the same canvas pixel however the
     canvas has been placed — which is what keeps the dots still, and what
     keeps two grounds' dots on one lattice. cx, cy are the pointer inside
     that box. */
  function draw(g, ox, oy, cx, cy) {
    const ctx = g.ctx;
    ctx.clearRect(0, 0, SPAN, SPAN);

    const i0 = Math.ceil(ox / GRID), i1 = Math.floor((ox + SPAN) / GRID);
    const j0 = Math.ceil(oy / GRID), j1 = Math.floor((oy + SPAN) / GRID);

    for (let i = i0; i <= i1; i++) {
      const px = i * GRID - ox;
      const dx = px - cx;
      if (dx < -R || dx > R) continue;
      for (let j = j0; j <= j1; j++) {
        const py = j * GRID - oy;
        const dy = py - cy;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < INNER || d > R) continue;
        /* Distance straight to a step. Anything past the last one has already
           been excluded by the radius test, so there is no faint tail of dots
           left over outside the pool. */
        const step = ((d - INNER) / REACH * g.ink.length) | 0;
        ctx.drawImage(g.sprites[step], px - half, py - half, box, box);
      }
    }
    g.drew = true;
  }

  let tx = 0, ty = 0, raf = 0, idle = 0, on = false;

  /* Under a dialog the pool is painted beneath an opaque sheet: every dot is
     invisible by construction, and the pointer is over the dialog rather than
     the page anyway. The overlays are static in the markup, so the list is
     read once and only a class is tested from here on — no query and no
     layout on a path that runs per pointermove. .xsel-locked is the custom
     select's sheet, which covers the page the same way. */
  const overlays = Array.prototype.slice.call(document.querySelectorAll('.overlay'));
  function covered() {
    if (document.body.classList.contains('xsel-locked')) return true;
    for (let i = 0; i < overlays.length; i++) {
      if (overlays[i].classList.contains('open')) return true;
    }
    return false;
  }

  /* dismiss() is the light going out — the class comes off and the pixels
     stay. This is the layer going away: pixels and backing stores both. */
  function unload() {
    dismiss();
    grounds.forEach(release);
  }

  /* One frame per move, coalesced: several pointermove events inside a frame
     schedule a single paint, and nothing is scheduled at all once the pointer
     stops. */
  function paint() {
    raf = 0;
    if (covered()) { unload(); return; }

    const ox = Math.round(tx - HALF), oy = Math.round(ty - HALF);
    const cx = tx - ox, cy = ty - oy;

    // The page's own canvas is fixed, so it is placed in viewport coordinates.
    if (grounds[0].freed) sizeGround(grounds[0]);
    grounds[0].el.style.transform =
      'translate3d(' + ox + 'px,' + oy + 'px,0)';
    draw(grounds[0], ox, oy, cx, cy);

    for (let i = 1; i < grounds.length; i++) {
      const g = grounds[i];
      /* Measured here, every frame, rather than cached against scroll and
         resize. A canopy moves and resizes for reasons no event reports: a
         reveal transition growing the section above it, a view switch, a font
         or image landing, the closing panel following the content between it
         and the fold. Caching it produced exactly the three faults it looked
         like it would — a rectangle a hundred pixels out of date put the pool
         that far off the cursor, one measured while its view was hidden stayed
         at zero width and the pool never appeared over the green at all, and
         anything in between made it flicker as the two disagreed. Two reads a
         frame, only while the pointer is moving, is what it costs to always be
         right. */
      /* Except when the veil's view is not the one on screen. Its host then
         measures as a zero rect and the overlap test below rejects it — but
         only after a forced layout read, per canopy, per frame. The class
         says the same thing for free, so while the reader is on another tab
         the read never happens and the veil gives its pixels back. */
      if (g.view && !g.view.classList.contains('on')) { release(g); continue; }
      const r = g.host.getBoundingClientRect();
      /* A canopy the pool does not reach is left alone — but it is cleared
         once on the way out, or it would keep the last dots it drew. A hidden
         view measures as a zero rect, which fails this test. */
      const over = r.width && r.height &&
                   ox < r.right && ox + SPAN > r.left &&
                   oy < r.bottom && oy + SPAN > r.top;
      if (!over) {
        if (g.drew) { g.ctx.clearRect(0, 0, SPAN, SPAN); g.drew = false; }
        continue;
      }
      /* Absolute inside the canopy, so the placement is the same viewport
         position expressed against the canopy's own origin. Deliberately not
         rounded: .canopy is centred with left:50% and a translate, so on an
         odd viewport width its own left edge falls on a half pixel. Rounding
         here would land the canvas half a pixel off the lattice its dots were
         drawn for; carrying the fraction through puts the canvas origin back
         on the whole viewport pixel the lattice assumes, which is also the
         one the page's own canvas is using. */
      if (g.freed) sizeGround(g);
      g.el.style.transform = 'translate3d(' +
        (ox - r.left).toFixed(2) + 'px,' + (oy - r.top).toFixed(2) + 'px,0)';
      draw(g, ox, oy, cx, cy);
    }
  }

  window.addEventListener('pointermove', function (e) {
    if (e.pointerType === 'touch') return;
    if (covered()) { if (on) unload(); return; }
    tx = e.clientX; ty = e.clientY;
    if (!on) {
      on = true;
      grounds.forEach(function (g) { g.el.classList.add('on'); });
    }
    clearTimeout(idle);
    idle = setTimeout(dismiss, IDLE);
    if (!raf) raf = requestAnimationFrame(paint);
  }, { passive: true });

  /* Off the window, into a background tab, or simply left alone: drop it
     rather than leaving a pool of light parked where the pointer was. */
  function dismiss() {
    clearTimeout(idle);
    if (!on) return;
    on = false;
    grounds.forEach(function (g) { g.el.classList.remove('on'); });
  }
  function revive() {
    if (on || covered()) return;
    on = true;
    grounds.forEach(function (g) { g.el.classList.add('on'); });
    clearTimeout(idle);
    idle = setTimeout(dismiss, IDLE);
  }
  document.addEventListener('mouseleave', dismiss);
  window.addEventListener('blur', dismiss);
  document.addEventListener('visibilitychange', function () { if (document.hidden) unload(); });

  /* A native <select> popup is browser chrome, not page content: the OS draws
     its own arrow over it whatever this page says about `cursor`, and there is
     no way to reach it. So while one is up, stand down — otherwise the arrow
     and a frozen pool sit on screen together, which is worse than either
     alone. The page receives no pointermove while the popup has the mouse, so
     the first move after it closes brings it back; the change that closes it
     does too, for the case where the pointer never moves again. */
  document.addEventListener('mousedown', function (e) {
    if (e.target && e.target.tagName === 'SELECT') dismiss();
  }, true);
  document.addEventListener('change', function (e) {
    if (e.target && e.target.tagName === 'SELECT') revive();
  }, true);

  let rt = 0;
  window.addEventListener('resize', function () {
    clearTimeout(rt);
    rt = setTimeout(buildSprites, 140);   // only the device pixel ratio matters
  });

  buildSprites();
})();
/* ── The pointer ────────────────────────────────────────────────────────────
   The arrow is replaced by a brown disc, iPadOS-style: a tinted fill in a
   firmer ring, trailing the pointer by a few frames, swelling when it is over
   something that can be clicked and narrowing to a bar over text.

   The native cursor is only hidden once this element exists — the
   .cursor-dot-on class goes on <html> from here, so a touchscreen, a blocked
   script or an early return all leave the real cursor alone rather than
   leaving the page with no pointer at all.

   Cost is a transform per frame while the disc is catching up and nothing at
   all once it has: the loop ends the moment the gap closes, and the state
   changes ride on pointerover/pointerdown, which fire on crossings rather
   than on movement. The shape itself animates in CSS. */
(function initCursorDot() {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;

  const HALF = 13;                                 // half of the 26px box
  /* The lag is the whole character of the thing, but it is also motion the
     pointer did not ask for, so under reduced-motion the disc is simply
     pinned to the cursor. */
  const EASE = prefersReducedMotion() ? 1 : 0.3;

  const HOT  = 'a,button,summary,label,select,[role="button"],[role="tab"],' +
               '[role="option"],[onclick],.brand-pill,.sec-dot,.mode-pill button';
  const BEAM = 'input:not([type="checkbox"]):not([type="radio"]):not([type="range"])' +
               ':not([type="submit"]):not([type="button"]),textarea,[contenteditable="true"]';

  const el = document.createElement('div');
  el.id = 'cursor-dot';
  el.setAttribute('aria-hidden', 'true');
  document.body.appendChild(el);
  document.documentElement.classList.add('cursor-dot-on');

  let x = 0, y = 0, tx = 0, ty = 0;
  let placed = false, raf = 0, on = false, hot = false, beam = false;

  function frame() {
    x += (tx - x) * EASE;
    y += (ty - y) * EASE;
    const dx = tx - x, dy = ty - y;
    /* Within a twentieth of a pixel there is nothing left to show, so the
       loop stops rather than easing forever toward the cursor. */
    const done = dx * dx + dy * dy < 0.05;
    if (done) { x = tx; y = ty; }
    el.style.transform =
      'translate3d(' + (x - HALF).toFixed(1) + 'px,' + (y - HALF).toFixed(1) + 'px,0)';
    raf = done ? 0 : requestAnimationFrame(frame);
  }

  document.addEventListener('pointermove', function (e) {
    if (e.pointerType === 'touch') return;
    tx = e.clientX; ty = e.clientY;
    if (!placed) { placed = true; x = tx; y = ty; }   // no flight in from 0,0
    if (!on) { on = true; el.classList.add('on'); }
    if (!raf) raf = requestAnimationFrame(frame);
  }, { passive: true });

  /* pointerover fires once per element crossing, not per move, so the two
     closest() walks here cost far less than they look like they do. */
  document.addEventListener('pointerover', function (e) {
    const t = e.target;
    const isEl = t && t.nodeType === 1;
    const h = isEl && !!t.closest(HOT);
    const b = isEl && !!t.closest(BEAM);
    if (h !== hot)  { hot  = h; el.classList.toggle('hot', h); }
    if (b !== beam) { beam = b; el.classList.toggle('beam', b); }
  }, { passive: true });

  document.addEventListener('pointerdown', function () { el.classList.add('down'); }, { passive: true });
  document.addEventListener('pointerup',   function () { el.classList.remove('down'); }, { passive: true });

  /* Off the window: hide it, and drop the pressed state with it — a
     pointerup that lands outside never reaches us. */
  function dismiss() {
    if (on) { on = false; el.classList.remove('on'); }
    el.classList.remove('down');
  }
  function revive() {
    if (!on) { on = true; el.classList.add('on'); }
  }
  document.addEventListener('mouseleave', dismiss);
  window.addEventListener('blur', dismiss);

  /* A native <select> popup is browser chrome, not page content: the OS draws
     its own arrow over it whatever this page says about `cursor`, and there is
     no way to reach it. So while one is up, stand down — otherwise the arrow
     and a frozen disc sit on screen together, which is worse than either
     alone. The page receives no pointermove while the popup has the mouse, so
     the first move after it closes brings it back; the change that closes it
     does too, for the case where the pointer never moves again. */
  document.addEventListener('mousedown', function (e) {
    if (e.target && e.target.tagName === 'SELECT') dismiss();
  }, true);
  document.addEventListener('change', function (e) {
    if (e.target && e.target.tagName === 'SELECT') revive();
  }, true);
})();

// ─── INITIALIZATION ON EVERY PAGE REFRESH ───
document.addEventListener('DOMContentLoaded', () => {
  const existingUser = window.DB.get('user', null);
  if (!existingUser || !existingUser.isLoggedIn) {
    window.setCleanDefaultState();
  } else {
    renderDatabaseUI();
  }
  
  updateModels();
  renderShop('dev', 'all');

  // Upgrades the Sell tab's teardown to WebGL when three.js and the GPU allow
  // it; a false return just leaves the SVG teardown in place.
  Teardown3D.init();

  // ALWAYS RESET SELL & DISASSEMBLE TO CLEAN DEFAULT ON REFRESH
  resetSellAndDisassembleToDefault();
  if (typeof setRepairDevice === 'function') setRepairDevice('phone');
  if (typeof prefillRepairDelivery === 'function') prefillRepairDelivery();
  if (typeof renderScheduledPickups === 'function') renderScheduledPickups();
});

/* ─────────────────────────────────────────────────────────────────────────
   TABLET ENGINE & DOORSTEP REPAIR STUDIO (Phones · Laptops · Tablets)
   ───────────────────────────────────────────────────────────────────────── */

const TABLET_BRANDS = {
  apple_tab: [
    'iPad Pro 13" M4 OLED (2024)', 'iPad Pro 11" M4 OLED (2024)',
    'iPad Air 13" M2 (2024)', 'iPad Air 11" M2 (2024)',
    'iPad Pro 12.9" M2 (2022)', 'iPad Pro 11" M2 (2022)',
    'iPad 10th Gen 10.9" (2022)', 'iPad Air 5th Gen M1 (2022)',
    'iPad Mini 6th Gen (2021)', 'iPad 9th Gen 10.2" (2021)',
    'iPad Pro 11" (2018 Vintage)'
  ],
  samsung_tab: [
    'Galaxy Tab S9 Ultra 14.6" (2023)', 'Galaxy Tab S9+ 12.4" (2023)',
    'Galaxy Tab S9 11" (2023)', 'Galaxy Tab S9 FE+ (2023)',
    'Galaxy Tab S8 Ultra (2022)', 'Galaxy Tab S8 (2022)',
    'Galaxy Tab A9+ 5G (2023)', 'Galaxy Tab S6 Lite (2022)'
  ],
  xiaomi_tab: [
    'Xiaomi Pad 6S Pro 12.4" (2024)', 'Xiaomi Pad 6 (256GB, 2023)',
    'Redmi Pad Pro 5G (2024)', 'Xiaomi Pad 5 (128GB, 2021)', 'Redmi Pad SE (2023)'
  ],
  oneplus_tab: [
    'OnePlus Pad 2 (Snapdragon 8 Gen 3, 2024)', 'OnePlus Pad 11.6" (2023)', 'OnePlus Pad Go (2023)'
  ],
  lenovo_tab: [
    'Lenovo Legion Tab Y700 (2024)', 'Lenovo Tab P12 Pro OLED (2022)',
    'Lenovo Tab P12 (2023)', 'Lenovo Tab M11 (2024)'
  ],
  google_tab: [
    'Google Pixel Tablet 11" (256GB)', 'Google Pixel Tablet 11" (128GB)'
  ],
  microsoft_tab: [
    'Surface Go 4 (Intel N200, 2023)', 'Surface Go 3 (Core i3, 2021)'
  ],
  realme_tab: [
    'Realme Pad 2 (256GB LTE, 2023)', 'Realme Pad X 5G (2022)', 'Realme Pad Mini (2022)'
  ]
};

const TABLET_MSRP = {
  'iPad Pro 13" M4 OLED (2024)': 129900,
  'iPad Pro 11" M4 OLED (2024)': 99900,
  'iPad Air 13" M2 (2024)': 79900,
  'iPad Air 11" M2 (2024)': 59900,
  'iPad Pro 12.9" M2 (2022)': 112900,
  'iPad Pro 11" M2 (2022)': 81900,
  'iPad 10th Gen 10.9" (2022)': 39900,
  'iPad Air 5th Gen M1 (2022)': 54900,
  'iPad Mini 6th Gen (2021)': 49900,
  'iPad 9th Gen 10.2" (2021)': 30900,
  'iPad Pro 11" (2018 Vintage)': 45000,
  'Galaxy Tab S9 Ultra 14.6" (2023)': 108999,
  'Galaxy Tab S9+ 12.4" (2023)': 90999,
  'Galaxy Tab S9 11" (2023)': 72999,
  'Galaxy Tab S9 FE+ (2023)': 46999,
  'Galaxy Tab S8 Ultra (2022)': 99999,
  'Galaxy Tab S8 (2022)': 58999,
  'Galaxy Tab A9+ 5G (2023)': 20999,
  'Galaxy Tab S6 Lite (2022)': 27999,
  'Xiaomi Pad 6S Pro 12.4" (2024)': 49999,
  'Xiaomi Pad 6 (256GB, 2023)': 28999,
  'Redmi Pad Pro 5G (2024)': 24999,
  'Xiaomi Pad 5 (128GB, 2021)': 26999,
  'Redmi Pad SE (2023)': 14999,
  'OnePlus Pad 2 (Snapdragon 8 Gen 3, 2024)': 39999,
  'OnePlus Pad 11.6" (2023)': 37999,
  'OnePlus Pad Go (2023)': 19999,
  'Lenovo Legion Tab Y700 (2024)': 34999,
  'Lenovo Tab P12 Pro OLED (2022)': 59999,
  'Lenovo Tab P12 (2023)': 31999,
  'Lenovo Tab M11 (2024)': 17999,
  'Google Pixel Tablet 11" (256GB)': 49999,
  'Google Pixel Tablet 11" (128GB)': 42999,
  'Surface Go 4 (Intel N200, 2023)': 54999,
  'Surface Go 3 (Core i3, 2021)': 44999,
  'Realme Pad 2 (256GB LTE, 2023)': 19999,
  'Realme Pad X 5G (2022)': 25999,
  'Realme Pad Mini (2022)': 10999
};

let tabletCondMult = 1.0;

function updateTabletModels() {
  const brandEl = document.getElementById('tb-brand');
  const sel = document.getElementById('tb-model');
  if (!brandEl || !sel) return;
  const brand = brandEl.value;
  sel.innerHTML = '<option value="" disabled selected>(Choose Model)</option>';
  if (brand && TABLET_BRANDS[brand]) {
    TABLET_BRANDS[brand].forEach(m => {
      const o = document.createElement('option');
      o.value = m;
      o.textContent = m;
      sel.appendChild(o);
    });
  }
}

function setTabletCond(cond, btn) {
  tabletCondMult = COND_MULT[cond] || 1.0;
  document.querySelectorAll('#tb-cond-chips .brand-pill').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  refreshTabletEstimate();
}

function refreshTabletEstimate() {
  const model = document.getElementById('tb-model')?.value || '';
  const yr = parseInt(document.getElementById('tb-buy-year')?.value || '2024', 10);
  const mo = parseInt(document.getElementById('tb-buy-month')?.value || '6', 10);
  const titleEl = document.getElementById('tb-stage-title');
  if (!model) {
    if (titleEl) titleEl.textContent = 'Select a tablet to inspect';
    ['tb-est-total', 'tb-payout-big', 'tb-v-disp', 'tb-v-board', 'tb-v-bat', 'tb-v-body'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.textContent = '₹0';
    });
    return { model: '', net: 0 };
  }
  const msrp = TABLET_MSRP[model] || 39999;
  const ageMonths = Math.max(1, (2026 - yr) * 12 + (12 - mo));
  const decay = Math.max(0.22, Math.pow(1 - 0.017, ageMonths));
  const net = Math.round((msrp * 0.62 * decay * tabletCondMult) / 50) * 50;
  const disp = Math.round(net * 0.34);
  const board = Math.round(net * 0.38);
  const bat = Math.round(net * 0.14);
  const body = Math.max(0, net - disp - board - bat);
  if (titleEl) titleEl.textContent = model;
  const setT = (id, val) => { const e = document.getElementById(id); if (e) e.textContent = '₹' + val.toLocaleString('en-IN'); };
  setT('tb-est-total', net);
  setT('tb-payout-big', net);
  setT('tb-v-disp', disp);
  setT('tb-v-board', board);
  setT('tb-v-bat', bat);
  setT('tb-v-body', body);
  if (typeof TabletTeardown3D !== 'undefined' && TabletTeardown3D.ready) {
    TabletTeardown3D.setValue('display', '₹' + disp.toLocaleString('en-IN'));
    TabletTeardown3D.setValue('logic', '₹' + board.toLocaleString('en-IN'));
    TabletTeardown3D.setValue('battery', '₹' + bat.toLocaleString('en-IN'));
    TabletTeardown3D.setValue('chassis', '₹' + body.toLocaleString('en-IN'));
  }
  return { model, net, disp, board, bat, body };
}

function runTabletDisassembly() {
  const q = refreshTabletEstimate();
  if (!q.model) return toast('Please choose your tablet brand and model first.');
  const badge = document.getElementById('tb-dis-badge');
  if (badge) {
    badge.textContent = 'Separating hardware…';
    badge.className = 'shrink-0 whitespace-nowrap text-xs font-bold px-2.5 py-1 rounded-full bg-amber-100 text-amber-800';
  }
  if (typeof TabletTeardown3D !== 'undefined' && TabletTeardown3D.ready) {
    TabletTeardown3D.explode();
  }
  setTimeout(() => {
    if (badge) {
      badge.textContent = 'Disassembled';
      badge.className = 'shrink-0 whitespace-nowrap text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800';
    }
    toast(`Disassembled ${q.model}: ₹${q.net.toLocaleString('en-IN')} BOM value`);
  }, (typeof TabletTeardown3D !== 'undefined' && TabletTeardown3D.ready) ? 1400 : 100);
}

function lockTabletQuote() {
  const q = refreshTabletEstimate();
  if (!q.model || q.net <= 0) return toast('Select a tablet brand and model before locking your quote.');
  const quotes = window.DB.get('quotes', []);
  quotes.unshift({ id: 'tq-' + Date.now(), title: q.model, condition: 'Tablet BOM', price: q.net, status: 'Quote Locked', hub: 'Bhatpara Central' });
  window.DB.set('quotes', quotes);
  toast(`Tablet quote locked for ${q.model} at ₹${q.net.toLocaleString('en-IN')}!`);
  openModal('pickup-modal');
}

function resetTabletToDefault() {
  const b = document.getElementById('tb-brand');
  const m = document.getElementById('tb-model');
  if (b) b.value = '';
  if (m) m.innerHTML = '<option value="" disabled selected>(Choose Model)</option>';
  tabletCondMult = 1.0;
  const badge = document.getElementById('tb-dis-badge');
  if (badge) {
    badge.textContent = 'Ready to Analyze';
    badge.className = 'shrink-0 whitespace-nowrap text-xs font-bold px-2.5 py-1 rounded-full bg-slate-100 text-slate-600';
  }
  if (typeof TabletTeardown3D !== 'undefined' && TabletTeardown3D.ready) {
    TabletTeardown3D.assemble();
  }
  refreshTabletEstimate();
}

/* ── TABLET TEARDOWN 3D (WebGL Three.js) ────────────────────────────────── */
const TabletTeardown3D = (function () {
  const W = 12.2, H = 16.4, EXPLODE_MS = 1400;
  const TB_ACCENT = { display: '#2F7C93', logic: '#3A5EA8', battery: '#555C55', chassis: '#8A6A44' };
  const TB_TEXT   = { display: 'Display', logic: 'Logic Spine', battery: 'Dual Battery', chassis: 'Chassis' };
  const M = {
    glass:   { color: 0x070A11, metalness: 0.60, roughness: 0.14 },
    screen:  { color: 0x050C0E, metalness: 0.08, roughness: 0.18, emissive: 0x0A2530, emissiveIntensity: 0.30 },
    board:   { color: 0x18376E, metalness: 0.25, roughness: 0.56 },
    chip:    { color: 0x0E1318, metalness: 0.45, roughness: 0.32 },
    ihs:     { color: 0xCFD8DC, metalness: 0.94, roughness: 0.20 },
    gold:    { color: 0xE2B657, metalness: 0.98, roughness: 0.16 },
    cell:    { color: 0x262C33, metalness: 0.30, roughness: 0.55 },
    cellLbl: { color: 0xE8BA5A, metalness: 0.30, roughness: 0.45 },
    copper:  { color: 0xCA6D28, metalness: 0.92, roughness: 0.25 },
    chassis: { color: 0x4A4E50, metalness: 0.88, roughness: 0.30 },
    dark:    { color: 0x101417, metalness: 0.30, roughness: 0.50 }
  };

  let renderer, scene, camera, root, raf = null;
  let parts = [], labelHost, canvas, host;
  let _ready = false, progress = 0, from = 0, to = 0, tweenStart = 0, tweening = false;
  let drag = { on: false, x: 0, y: 0, az: 0, el: 0 }, idle = 0;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeOut = (p) => 1 - Math.pow(1 - clamp(p, 0, 1), 3);
  const mat = (s) => new THREE.MeshStandardMaterial(s);
  const box = (w, h, d, s) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(s));

  function slab(w, h, d, r, spec) {
    const s = new THREE.Shape(), x = -w / 2, z = -d / 2;
    s.moveTo(x, z + r);
    s.lineTo(x, z + d - r); s.quadraticCurveTo(x, z + d, x + r, z + d);
    s.lineTo(x + w - r, z + d); s.quadraticCurveTo(x + w, z + d, x + w, z + d - r);
    s.lineTo(x + w, z + r); s.quadraticCurveTo(x + w, z, x + w - r, z);
    s.lineTo(x + r, z); s.quadraticCurveTo(x, z, x, z + r);
    const bevel = Math.min(0.04, d * 0.20);
    const g = new THREE.ExtrudeGeometry(s, { depth: h - bevel * 2, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 8 });
    g.rotateX(Math.PI / 2);
    g.translate(0, h / 2, 0);
    g.computeVertexNormals();
    return new THREE.Mesh(g, mat(spec));
  }

  function buildDisplay() {
    const g = new THREE.Group();
    g.add(slab(W, 0.24, H, 0.85, M.glass));
    const scr = slab(W - 0.8, 0.06, H - 0.8, 0.55, M.screen);
    scr.position.y = 0.14;
    g.add(scr);
    const cam = box(0.4, 0.08, 0.4, M.chip);
    cam.position.set(0, 0.16, -H / 2 + 0.25);
    g.add(cam);
    return g;
  }

  function buildBoard() {
    const g = new THREE.Group();
    const spine = slab(3.6, 0.22, H - 2.2, 0.35, M.board);
    g.add(spine);
    const soc = box(2.2, 0.18, 2.2, M.ihs);
    soc.position.set(0, 0.18, -1.5);
    g.add(soc);
    [-4.5, 2.5, 5.2].forEach(z => {
      const ic = box(1.8, 0.14, 1.4, M.chip);
      ic.position.set(0, 0.16, z);
      g.add(ic);
    });
    const usb = box(1.6, 0.22, 0.9, M.gold);
    usb.position.set(0, 0.12, H / 2 - 1.2);
    g.add(usb);
    return g;
  }

  function buildBattery() {
    const g = new THREE.Group();
    [-3.7, 3.7].forEach(x => {
      const cell = slab(3.8, 0.42, H - 2.8, 0.35, M.cell);
      cell.position.set(x, 0, 0);
      g.add(cell);
      const lbl = box(1.8, 0.03, 5.0, M.cellLbl);
      lbl.position.set(x, 0.44, 0);
      g.add(lbl);
    });
    const coil = new THREE.Mesh(new THREE.TorusGeometry(1.1, 0.06, 8, 36), mat(M.copper));
    coil.rotation.x = Math.PI / 2;
    coil.position.set(5.4, 0.3, 0);
    g.add(coil);
    return g;
  }

  function buildChassis() {
    const g = new THREE.Group();
    g.add(slab(W + 0.3, 0.48, H + 0.3, 0.95, M.chassis));
    const cav = slab(W - 0.5, 0.08, H - 0.5, 0.70, M.dark);
    cav.position.y = 0.44;
    g.add(cav);
    const camBump = slab(2.6, 0.22, 2.6, 0.5, M.dark);
    camBump.position.set(-W / 2 + 1.9, -0.18, -H / 2 + 1.9);
    g.add(camBump);
    return g;
  }

  function makeLabel(key) {
    const el = document.createElement('div');
    el.className = 'td-label';
    el.style.setProperty('--td-accent', TB_ACCENT[key] || '#284139');
    el.innerHTML = '<span class="td-dot"></span><span class="td-stem"></span><span class="td-txt">' +
      '<span class="td-name">' + (TB_TEXT[key] || key) + '</span>' +
      '<span class="td-val" data-tbpart3d="' + key + '">₹0</span></span>';
    labelHost.appendChild(el);
    return el;
  }

  function buildScene() {
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xFFFFFF);
    root = new THREE.Group();
    scene.add(root);
    root.scale.set(0.74, 0.74, 0.74);
    scene.add(new THREE.HemisphereLight(0xFFFBF2, 0xEAE7DF, 0.75));
    const key = new THREE.DirectionalLight(0xFFFAF0, 0.95);
    key.position.set(14, 22, 16);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0x94B8D2, 0.35);
    fill.position.set(-16, 10, 10);
    scene.add(fill);

    const defs = [
      { key: 'chassis', build: buildChassis, seatY: 0.0,  apartY: -5.4 },
      { key: 'battery', build: buildBattery, seatY: 0.22, apartY: -1.6 },
      { key: 'logic',   build: buildBoard,   seatY: 0.34, apartY:  2.2 },
      { key: 'display', build: buildDisplay, seatY: 0.52, apartY:  6.0 }
    ];
    parts = defs.map(d => {
      const group = d.build();
      group.position.y = d.seatY;
      root.add(group);
      const anchor = new THREE.Object3D();
      anchor.position.set(W / 2 + 0.6, 0.2, 0);
      group.add(anchor);
      return { group, key: d.key, seatY: d.seatY, apartY: d.apartY, anchor, label: null };
    });
    labelHost = document.getElementById('tb-teardown-labels');
    if (labelHost) {
      labelHost.innerHTML = '';
      parts.forEach(p => { p.label = makeLabel(p.key); });
    }
  }

  function resize() {
    if (!renderer || !canvas || !host) return;
    const w = host.clientWidth || 360, h = host.clientHeight || 420;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = w < 600 ? 36 : 30;
    camera.updateProjectionMatrix();
  }

  function apply(t) {
    const e = easeOut(t);
    parts.forEach(p => { p.group.position.y = lerp(p.seatY, p.apartY, e); });
    const w = host ? host.clientWidth : 360;
    const isMob = w < 600;
    const r = lerp(isMob ? 46 : 38, isMob ? 56 : 48, e);
    const az = lerp(0.32, 0.42, e) + drag.az + Math.sin(idle) * 0.05;
    const el = clamp(lerp(0.62, 0.42, e) + drag.el, 0.12, Math.PI / 2 - 0.1);
    camera.position.set(r * Math.sin(az) * Math.cos(el), r * Math.sin(el), r * Math.cos(az) * Math.cos(el));
    camera.lookAt(lerp(0, isMob ? 3.4 : 2.8, e), lerp(0.2, 0.4, e), 0);

    if (!labelHost || !host) return;
    const h = host.clientHeight;
    const placed = [];
    parts.forEach(p => {
      if (!p.label) return;
      if (t < 0.25) { p.label.style.opacity = '0'; return; }
      const v = new THREE.Vector3();
      p.anchor.getWorldPosition(v);
      v.project(camera);
      const minX = isMob ? w * 0.46 : w * 0.50;
      const sx = clamp((v.x * 0.5 + 0.5) * w, minX, Math.max(minX, w - (isMob ? 112 : 138)));
      const sy = clamp((-v.y * 0.5 + 0.5) * h, 24, h - 24);
      if (v.z < 1) placed.push({ p, sx, sy });
      else p.label.style.opacity = '0';
    });
    placed.sort((a, b) => a.sy - b.sy);
    const minGap = isMob ? 38 : 48;
    for (let i = 1; i < placed.length; i++) {
      if (placed[i].sy < placed[i - 1].sy + minGap) placed[i].sy = placed[i - 1].sy + minGap;
    }
    placed.forEach(({ p, sx, sy }) => {
      p.label.style.opacity = String(clamp((t - 0.25) / 0.35, 0, 1));
      p.label.style.transform = `translate(${sx.toFixed(1)}px,${sy.toFixed(1)}px) translate(0,-50%)`;
    });
  }

  function loop(ts) {
    raf = requestAnimationFrame(loop);
    if (tweening) {
      const elapsed = (ts - tweenStart) / EXPLODE_MS;
      progress = from + (to - from) * clamp(elapsed, 0, 1);
      if (elapsed >= 1) { progress = to; tweening = false; }
    }
    if (!drag.on) idle += 0.002;
    apply(progress);
    renderer.render(scene, camera);
  }

  function init(hostEl) {
    if (_ready) { resize(); return true; }
    if (!window.THREE) return false;
    host = hostEl;
    canvas = document.getElementById('tb-teardown-canvas');
    if (!canvas) return false;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      if (THREE.sRGBEncoding !== undefined) renderer.outputEncoding = THREE.sRGBEncoding;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
    } catch (e) { return false; }
    camera = new THREE.PerspectiveCamera(32, 1, 0.1, 300);
    buildScene();
    resize();
    if (window.ResizeObserver) new ResizeObserver(() => resize()).observe(host);
    else window.addEventListener('resize', resize);
    canvas.addEventListener('mousedown', e => { drag.on = true; drag.x = e.clientX; drag.y = e.clientY; }, { passive: true });
    window.addEventListener('mousemove', e => { if (!drag.on) return; drag.az += (e.clientX - drag.x) * 0.007; drag.el = clamp(drag.el - (e.clientY - drag.y) * 0.007, -0.4, 0.5); drag.x = e.clientX; drag.y = e.clientY; }, { passive: true });
    window.addEventListener('mouseup', () => { drag.on = false; }, { passive: true });
    canvas.addEventListener('touchstart', e => { if (e.touches.length === 1) { drag.on = true; drag.x = e.touches[0].clientX; drag.y = e.touches[0].clientY; } }, { passive: true });
    canvas.addEventListener('touchmove', e => { if (!drag.on || e.touches.length !== 1) return; drag.az += (e.touches[0].clientX - drag.x) * 0.007; drag.el = clamp(drag.el - (e.touches[0].clientY - drag.y) * 0.007, -0.4, 0.5); drag.x = e.touches[0].clientX; drag.y = e.touches[0].clientY; }, { passive: true });
    canvas.addEventListener('touchend', () => { drag.on = false; }, { passive: true });
    apply(0);
    raf = requestAnimationFrame(loop);
    _ready = true;
    return true;
  }

  function setValue(key, text) {
    if (!labelHost) return;
    const el = labelHost.querySelector('[data-tbpart3d="' + key + '"]');
    if (el) el.textContent = text;
  }
  function explode() { from = progress; to = 1; tweenStart = performance.now(); tweening = true; }
  function assemble() { from = progress; to = 0; tweenStart = performance.now(); tweening = true; }
  return { get ready() { return _ready; }, init, explode, assemble, setValue };
})();

function initTabletTeardown3D() {
  const hostEl = document.getElementById('tb-disassembly-stage');
  if (hostEl && typeof TabletTeardown3D !== 'undefined') TabletTeardown3D.init(hostEl);
}

const REPAIR_SERVICES = [
  { id: 'screen',  name: 'Display & Touch Assembly', base: 1490, pct: 0.145, icon: 'fa-mobile-screen', desc: 'OLED/AMOLED swap with TrueTone & fingerprint calibration' },
  { id: 'glass',   name: 'Front Glass OCA Reglaze',  base: 990,  pct: 0.055, icon: 'fa-wand-magic-sparkles', desc: 'Keep original display when only outer glass is cracked' },
  { id: 'battery', name: 'Zero-Cycle OEM Battery',   base: 790,  pct: 0.042, icon: 'fa-battery-three-quarters', desc: 'Fresh Li-ion cell with adhesive seal & BMS reset' },
  { id: 'port',    name: 'Charging Port & Mic Flex', base: 590,  pct: 0.028, icon: 'fa-plug-circle-bolt', desc: 'USB-C / Lightning sub-board & primary mic replacement' },
  { id: 'board',   name: 'Motherboard / PMIC Rebuild', base: 1490, pct: 0.165, icon: 'fa-microchip', desc: 'No-power, boot-loop & BGA micro-soldering without wipe' },
  { id: 'water',   name: 'Liquid & Corrosion Revival', base: 1190, pct: 0.055, icon: 'fa-droplet-slash', desc: 'Ultrasonic IPA bath, short isolation & gasket reseal' },
  { id: 'camera',  name: 'Rear Camera & OIS Lens',   base: 990,  pct: 0.095, icon: 'fa-camera', desc: 'OIS sensor module & sapphire camera glass replacement' },
  { id: 'housing', name: 'Back Glass & Frame Swap',  base: 890,  pct: 0.068, icon: 'fa-shield-halved', desc: 'Laser back glass replacement & chassis straightening' }
];

const LAPTOP_REPAIR_SERVICES = [
  { id: 'lp_screen',  name: 'Retina / IPS Panel Swap',   base: 2990, pct: 0.160, icon: 'fa-laptop', desc: 'Flickering, cracked or dead backlight display lid swap' },
  { id: 'lp_battery', name: 'OEM Multi-Cell Battery',    base: 1990, pct: 0.055, icon: 'fa-battery-three-quarters', desc: 'Swollen or degraded Li-polymer pack replacement' },
  { id: 'lp_kb',      name: 'Backlit Keyboard & Trackpad', base: 1490, pct: 0.055, icon: 'fa-keyboard', desc: 'Sticky keys, spill-damaged switches & Force Touch pad' },
  { id: 'lp_hinge',   name: 'Hinge & Lid Frame Rebuild', base: 1290, pct: 0.040, icon: 'fa-screwdriver-wrench', desc: 'Broken hinge mounts & display bezel reinforcement' },
  { id: 'lp_board',   name: 'Logic Board & GPU Reball',  base: 2490, pct: 0.180, icon: 'fa-microchip', desc: 'Dead VRM/USB-C controller & BGA micro-soldering' },
  { id: 'lp_thermal', name: 'Thermal Paste & Fan Clean', base: 990,  pct: 0.015, icon: 'fa-fan', desc: 'PTM7950 thermal service & dual-fan bearing swap' }
];

const TABLET_REPAIR_SERVICES = [
  { id: 'tb_screen',  name: 'Display & Digitizer Swap',  base: 1990, pct: 0.155, icon: 'fa-tablet-screen-button', desc: 'Cracked Retina/OLED or dead Apple Pencil digitizer' },
  { id: 'tb_glass',   name: 'Front Glass OCA Reglaze',   base: 1290, pct: 0.055, icon: 'fa-wand-magic-sparkles', desc: 'Save original LCD/OLED when outer glass only cracks' },
  { id: 'tb_battery', name: 'Dual-Cell Tablet Battery',  base: 1490, pct: 0.048, icon: 'fa-battery-three-quarters', desc: 'Swollen pouch cell replacement & frame reseal' },
  { id: 'tb_port',    name: 'USB-C / Smart Connector',   base: 890,  pct: 0.030, icon: 'fa-plug-circle-bolt', desc: 'Loose charging port or Pogo-pin flex replacement' },
  { id: 'tb_board',   name: 'Logic Spine / PMIC Repair', base: 1990, pct: 0.160, icon: 'fa-microchip', desc: 'No-boot or liquid-shorted PMIC micro-soldering' },
  { id: 'tb_frame',   name: 'CNC Frame Straightening',   base: 990,  pct: 0.045, icon: 'fa-shield-halved', desc: 'Bent aluminum corner & enclosure alignment' }
];

const POWER_SUGGESTED_REPAIRS = {
  partial:      { label: 'Powers on & usable (partial damage)', services: ['screen'], tip: 'Partial damage mode: select any specific hardware layers you want repaired below.' },
  display_dead: { label: 'Cracked / black screen / touch dead', services: ['screen'], tip: 'Display & Touch Assembly selected for black or unresponsive screens.' },
  glass_only:   { label: 'Cracked outer glass (touch & display work)', services: ['glass'], tip: 'Front Glass OCA Reglaze saves up to 40% while keeping your original OLED!' },
  battery_bad:  { label: 'Rapid drain / swollen back panel', services: ['battery'], tip: 'Zero-Cycle OEM Battery Swap selected for swollen or fast-draining cells.' },
  no_charge:    { label: 'Won\'t charge / loose port', services: ['port', 'battery'], tip: 'Charging Port Flex & Battery health check selected.' },
  bootloop:     { label: 'Boot loop / stuck on logo / won\'t turn on', services: ['board', 'battery'], tip: 'Motherboard PMIC rebuild selected — keeps your photos and data intact.' },
  water:        { label: 'Water / liquid spill damage', services: ['water', 'board'], tip: 'Ultrasonic IPA bath & corrosion isolation selected.' }
};

const LAPTOP_POWER_SUGGESTED_REPAIRS = {
  partial:      { label: 'Powers on & usable (partial damage)', services: ['lp_screen'], tip: 'Partial damage mode: select any laptop hardware modules you want restored below.' },
  display_dead: { label: 'Cracked / flickering / dim display', services: ['lp_screen'], tip: 'Retina / IPS Panel Swap selected.' },
  battery_bad:  { label: 'Swollen battery / shuts off unplugged', services: ['lp_battery'], tip: 'OEM Multi-Cell Battery replacement selected.' },
  kb_spill:     { label: 'Spill on keyboard / unresponsive keys', services: ['lp_kb', 'lp_board'], tip: 'Keyboard & Logic Board ultrasonic check selected.' },
  overheat:     { label: 'Loud fans / thermal throttling', services: ['lp_thermal'], tip: 'Thermal Paste & Dual-Fan service selected.' },
  no_boot:      { label: 'No power / USB-C dead', services: ['lp_board'], tip: 'Logic Board USB-C controller & VRM micro-soldering selected.' }
};

const TABLET_POWER_SUGGESTED_REPAIRS = {
  partial:       { label: 'Powers on & usable (partial damage)', services: ['tb_screen'], tip: 'Partial damage mode: select any tablet hardware layers you want restored below.' },
  display_dead:  { label: 'Cracked / black screen / stylus touch dead', services: ['tb_screen'], tip: 'Full Display & Digitizer swap selected.' },
  glass_only:    { label: 'Cracked outer glass (display & touch work)', services: ['tb_glass'], tip: 'Front Glass OCA Reglazing saves up to 45%.' },
  battery_drain: { label: 'Rapid drain / swollen battery lifting glass', services: ['tb_battery'], tip: 'Dual-Cell Battery swap selected.' },
  no_charge:     { label: 'Won\'t charge / loose USB-C port', services: ['tb_port', 'tb_battery'], tip: 'USB-C port wear and dual-cell battery check selected.' },
  no_boot:       { label: 'Won\'t boot / boot loop / liquid spill', services: ['tb_board', 'tb_battery'], tip: 'Logic spine PMIC micro-soldering & battery diagnostics selected.' }
};

const REPAIR_DEVICE_BRANDS = {
  phone: [
    ['realme', 'Realme'], ['apple', 'Apple'], ['samsung', 'Samsung'], ['google', 'Google Pixel'],
    ['oneplus', 'OnePlus'], ['xiaomi', 'Xiaomi / Redmi'], ['oppo', 'Oppo'], ['vivo', 'Vivo / iQOO'],
    ['motorola', 'Motorola'], ['nothing', 'Nothing Phone'], ['nokia', 'Nokia']
  ],
  laptop: [
    ['apple_mac', 'Apple MacBook'], ['dell', 'Dell'], ['hp', 'HP'], ['lenovo', 'Lenovo'],
    ['asus', 'ASUS'], ['acer', 'Acer'], ['msi', 'MSI'], ['microsoft', 'Microsoft Surface']
  ],
  tablet: [
    ['apple_tab', 'Apple iPad'], ['samsung_tab', 'Samsung Galaxy Tab'], ['xiaomi_tab', 'Xiaomi Pad'],
    ['oneplus_tab', 'OnePlus Pad'], ['lenovo_tab', 'Lenovo Tab'], ['google_tab', 'Google Pixel Tablet'],
    ['microsoft_tab', 'Microsoft Surface Go'], ['realme_tab', 'Realme Pad']
  ]
};

const RepairState = {
  device: 'phone',
  selected: new Set(['screen']),
  lastPower: 'partial',
  dateLabel: 'Today',
  timeSlot: '12 PM – 4 PM',
  explodedAll: false
};

function getRepairCatalog() {
  if (RepairState.device === 'laptop') {
    return { services: LAPTOP_REPAIR_SERVICES, suggested: LAPTOP_POWER_SUGGESTED_REPAIRS, brands: LAPTOP_BRANDS, prices: LAPTOP_MSRP, label: 'Laptop', modelLabel: '2. Laptop Model' };
  }
  if (RepairState.device === 'tablet') {
    return { services: TABLET_REPAIR_SERVICES, suggested: TABLET_POWER_SUGGESTED_REPAIRS, brands: TABLET_BRANDS, prices: TABLET_MSRP, label: 'Tablet', modelLabel: '2. Tablet Model' };
  }
  return { services: REPAIR_SERVICES, suggested: POWER_SUGGESTED_REPAIRS, brands: BRANDS, prices: MODEL_MSRP, label: 'Phone', modelLabel: '2. Phone Model' };
}

function getRepairReferenceMsrp() {
  if (RepairState.device === 'laptop') return 65000;
  if (RepairState.device === 'tablet') return 40000;
  return 30000;
}

function getRepairModelMarketValue(brand, model) {
  const cat = getRepairCatalog();
  if (model && cat.prices && cat.prices[model]) return cat.prices[model];
  if (brand && cat.brands && cat.brands[brand] && cat.prices) {
    const vals = cat.brands[brand].map(m => cat.prices[m]).filter(Boolean);
    if (vals.length) return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
  }
  return 0;
}

function getRepairModelTierMultiplier(brand, model) {
  const msrp = getRepairModelMarketValue(brand, model);
  if (msrp > 0) {
    const ref = getRepairReferenceMsrp();
    return Math.min(2.35, Math.max(0.6, 0.55 + 0.45 * Math.pow(msrp / ref, 0.68)));
  }
  if (brand === 'apple' || brand === 'apple_mac' || brand === 'apple_lap' || brand === 'apple_tab') return 1.45;
  if (brand === 'samsung' || brand === 'google' || brand === 'samsung_tab' || brand === 'dell' || brand === 'microsoft') return 1.25;
  if (brand === 'oneplus' || brand === 'nothing' || brand === 'asus' || brand === 'lenovo' || brand === 'oneplus_tab') return 1.15;
  return 1.0;
}

function getRepairServicePrice(svc, brand, model) {
  const msrp = getRepairModelMarketValue(brand, model);
  const effectiveValue = msrp > 0 ? msrp : getRepairReferenceMsrp() * getRepairModelTierMultiplier(brand, model);
  const raw = svc.base + effectiveValue * (svc.pct || 0.06);
  return Math.round(raw / 10) * 10;
}

function openRepairWith(serviceId, deviceType) {
  if (deviceType) setRepairDevice(deviceType);
  else setRepairDevice(RepairState.device);
  if (serviceId) {
    RepairState.selected.clear();
    RepairState.selected.add(serviceId);
  }
  renderRepairServices();
  refreshRepairEstimate();
  nav('repair');
}

function updateRepairModels() {
  const brandEl = document.getElementById('rep-brand');
  const sel = document.getElementById('rep-model');
  if (!brandEl || !sel) return;
  const brand = brandEl.value;
  const cat = getRepairCatalog();
  sel.innerHTML = '<option value="" disabled selected>(Choose Model)</option>';
  if (brand && cat.brands && cat.brands[brand]) {
    cat.brands[brand].forEach(m => {
      const o = document.createElement('option');
      o.value = m;
      o.textContent = m;
      sel.appendChild(o);
    });
  }
}

function setRepairDevice(device) {
  if (!['phone', 'laptop', 'tablet'].includes(device)) device = 'phone';
  RepairState.device = device;
  RepairState.lastPower = 'partial';
  ['phone', 'laptop', 'tablet'].forEach(d => {
    const btn = document.getElementById('rep-dev-' + d);
    if (!btn) return;
    const active = d === device;
    btn.className = active
      ? 'px-4 py-2 rounded-xl font-bold text-xs bg-[#284139] text-white shadow-sm transition-all'
      : 'px-4 py-2 rounded-xl font-bold text-xs text-slate-600 hover:text-slate-900 transition-all';
  });
  const cat = getRepairCatalog();
  const modelLbl = document.getElementById('rep-model-label');
  if (modelLbl) modelLbl.textContent = cat.modelLabel;
  const brandEl = document.getElementById('rep-brand');
  if (brandEl) {
    const list = REPAIR_DEVICE_BRANDS[device] || [];
    brandEl.innerHTML = '<option value="" disabled selected>(Choose Brand)</option>' +
      list.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  }
  const modelEl = document.getElementById('rep-model');
  if (modelEl) modelEl.innerHTML = '<option value="" disabled selected>(Choose Model)</option>';
  const powerEl = document.getElementById('rep-power');
  if (powerEl) {
    powerEl.innerHTML = Object.entries(cat.suggested).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
  }
  RepairState.selected.clear();
  RepairState.selected.add(cat.services[0].id);
  const tipEl = document.getElementById('rep-tip-text');
  if (tipEl && cat.suggested.partial) tipEl.textContent = cat.suggested.partial.tip;
  const title3D = document.getElementById('rep-3d-title');
  if (title3D) title3D.textContent = `${cat.label} Hardware Assembly`;
  RepairState.explodedAll = false;
  const toggleBtn = document.getElementById('rep-3d-toggle-btn');
  if (toggleBtn) toggleBtn.innerHTML = '<i class="fa-solid fa-layer-group text-[#A85B28] mr-1"></i>Explode View';
  renderRepairServices();
  refreshRepairEstimate();
  if (typeof RepairStage3D !== 'undefined' && RepairStage3D.ready) RepairStage3D.setDevice(device);
}

function applyPowerSuggestedRepairs() {
  const power = document.getElementById('rep-power')?.value || 'partial';
  const cat = getRepairCatalog();
  const cfg = cat.suggested[power] || cat.suggested.partial;
  RepairState.lastPower = power;
  if (cfg && cfg.services) {
    RepairState.selected = new Set(cfg.services);
  }
  const tipEl = document.getElementById('rep-tip-text');
  if (tipEl && cfg) tipEl.textContent = cfg.tip;
  renderRepairServices();
  refreshRepairEstimate();
}

function toggleRepairService(id) {
  if (RepairState.selected.has(id)) {
    if (RepairState.selected.size > 1) RepairState.selected.delete(id);
  } else {
    RepairState.selected.add(id);
  }
  renderRepairServices();
  refreshRepairEstimate();
}

function renderRepairServices() {
  const grid = document.getElementById('rep-services-grid');
  if (!grid) return;
  const cat = getRepairCatalog();
  const brand = document.getElementById('rep-brand')?.value || '';
  const model = document.getElementById('rep-model')?.value || '';
  grid.innerHTML = cat.services.map(s => {
    const on = RepairState.selected.has(s.id);
    const p = getRepairServicePrice(s, brand, model);
    return `
      <button onclick="toggleRepairService('${s.id}')" class="text-left p-4 rounded-2xl border transition-all flex flex-col justify-between gap-2 ${on ? 'border-[#284139] bg-emerald-50/70 shadow-sm' : 'border-slate-200 bg-white hover:border-slate-300'}">
        <div class="flex items-start justify-between gap-2">
          <div class="w-9 h-9 rounded-xl flex items-center justify-center text-sm ${on ? 'bg-[#284139] text-white' : 'bg-slate-100 text-[#284139]'}"><i class="fa-solid ${s.icon}"></i></div>
          <span class="font-mono text-xs font-black text-[#A85B28]">₹${p.toLocaleString('en-IN')}</span>
        </div>
        <div>
          <p class="font-bold text-xs sm:text-sm text-slate-900">${s.name}</p>
          <p class="text-[11px] text-slate-500 mt-0.5">${s.desc}</p>
        </div>
      </button>`;
  }).join('');
}

function refreshRepairEstimate() {
  const cat = getRepairCatalog();
  const brand = document.getElementById('rep-brand')?.value || '';
  const model = document.getElementById('rep-model')?.value || '';
  const express = !!document.getElementById('rep-opt-express')?.checked;
  const loaner = !!document.getElementById('rep-opt-loaner')?.checked;
  const selectedSvcs = cat.services.filter(s => RepairState.selected.has(s.id));
  let total = 0;
  const linesHtml = selectedSvcs.map(s => {
    const p = getRepairServicePrice(s, brand, model);
    total += p;
    return `<div class="flex items-center justify-between"><span><i class="fa-solid ${s.icon} text-khaki-300 mr-1.5"></i>${s.name}</span><span class="font-mono font-bold text-white">₹${p.toLocaleString('en-IN')}</span></div>`;
  });
  if (express) { total += 490; linesHtml.push('<div class="flex items-center justify-between"><span>Express 24-Hr Lab</span><span class="font-mono font-bold text-white">₹490</span></div>'); }
  if (loaner)  { total += 190; linesHtml.push('<div class="flex items-center justify-between"><span>Standby 4G Backup Phone <span class="text-[10px] text-khaki-300">(Calls &amp; SMS only)</span></span><span class="font-mono font-bold text-white">₹190</span></div>'); }
  const sumEl = document.getElementById('rep-summary-lines');
  if (sumEl) sumEl.innerHTML = linesHtml.join('');
  const totEl = document.getElementById('rep-total');
  if (totEl) totEl.textContent = '₹' + total.toLocaleString('en-IN');
  const cntEl = document.getElementById('rep-selected-count');
  if (cntEl) {
    const mkt = model ? getRepairModelMarketValue(brand, model) : 0;
    const baseTxt = `${selectedSvcs.length} module${selectedSvcs.length === 1 ? '' : 's'} selected`;
    cntEl.textContent = mkt > 0 ? `${baseTxt} · Market ₹${mkt.toLocaleString('en-IN')}` : baseTxt;
  }
  if (typeof RepairStage3D !== 'undefined' && RepairStage3D.ready) RepairStage3D.sync(selectedSvcs, brand, model);
  return { total, selectedSvcs, brand, model };
}

function updateRepairSlotPreview() {
  const el = document.getElementById('rep-slot-preview');
  if (el) el.textContent = `${RepairState.dateLabel} · ${RepairState.timeSlot}`;
}

function selectRepairDate(btn, label) {
  RepairState.dateLabel = label;
  const custom = document.getElementById('rep-custom-date');
  if (custom) custom.value = '';
  document.querySelectorAll('.rep-date-btn').forEach(b => {
    b.className = 'rep-date-btn p-2.5 rounded-xl border border-slate-200 text-slate-700 font-bold text-xs text-center hover:bg-slate-50 transition-all';
  });
  if (btn) btn.className = 'rep-date-btn p-2.5 rounded-xl border border-[#284139] bg-teal-50 text-[#284139] font-bold text-xs text-center transition-all';
  updateRepairSlotPreview();
}

function selectRepairCustomDate(inp) {
  if (!inp || !inp.value) return;
  RepairState.dateLabel = inp.value;
  document.querySelectorAll('.rep-date-btn').forEach(b => {
    b.className = 'rep-date-btn p-2.5 rounded-xl border border-slate-200 text-slate-700 font-bold text-xs text-center hover:bg-slate-50 transition-all';
  });
  updateRepairSlotPreview();
}

function selectRepairTime(btn, slot) {
  RepairState.timeSlot = slot;
  document.querySelectorAll('.rep-time-btn').forEach(b => {
    b.className = 'rep-time-btn p-2.5 rounded-xl border border-slate-200 text-slate-700 font-bold text-[11px] text-center hover:bg-slate-50 transition-all';
  });
  if (btn) btn.className = 'rep-time-btn p-2.5 rounded-xl border border-[#284139] bg-teal-50 text-[#284139] font-bold text-[11px] text-center transition-all';
  updateRepairSlotPreview();
}

function prefillRepairDelivery() {
  const user = window.DB ? window.DB.get('user', {}) : {};
  const addrs = window.DB ? window.DB.get('addresses', []) : [];
  const nameEl = document.getElementById('rep-cust-name');
  const phoneEl = document.getElementById('rep-cust-phone');
  const addrEl = document.getElementById('rep-cust-addr');
  const hubEl = document.getElementById('rep-hub-name');
  const chipEl = document.getElementById('rep-hub-chip');
  if (nameEl && !nameEl.value && user.name) nameEl.value = user.name;
  if (phoneEl && !phoneEl.value && user.phone) phoneEl.value = user.phone;
  if (addrEl && !addrEl.value && addrs.length && addrs[0].street) addrEl.value = addrs[0].street;
  if (user.city) {
    if (hubEl) hubEl.textContent = user.city;
    if (chipEl) chipEl.textContent = user.city;
  }
  updateRepairSlotPreview();
}

function bookDoorstepRepair() {
  const err = document.getElementById('rep-error');
  if (err) err.classList.add('hidden');
  const showErr = (msg) => {
    if (err) { err.textContent = msg; err.classList.remove('hidden'); err.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    else toast(msg);
  };
  const cat = getRepairCatalog();
  const brand = document.getElementById('rep-brand')?.value || '';
  const model = document.getElementById('rep-model')?.value || '';
  if (!brand) return showErr(`Please select your ${cat.label.toLowerCase()} brand first.`);
  if (!model) return showErr(`Please choose your ${cat.label.toLowerCase()} model.`);

  const name = (document.getElementById('rep-cust-name')?.value || '').trim();
  const phone = (document.getElementById('rep-cust-phone')?.value || '').trim();
  const addr = (document.getElementById('rep-cust-addr')?.value || '').trim();
  const landmark = (document.getElementById('rep-cust-landmark')?.value || '').trim();
  const pin = (document.getElementById('rep-cust-pin')?.value || '').trim();
  if (!name || !phone || !addr) {
    return showErr('Please enter your full name, phone number, and pickup/delivery street address below.');
  }

  const est = refreshRepairEstimate();
  const hub = document.getElementById('rep-hub-name')?.textContent || 'Bhatpara Hub, WB';
  const fullAddr = [addr, landmark, pin].filter(Boolean).join(', ');
  const rec = {
    id: 'rep-' + Date.now(),
    device: RepairState.device,
    brand,
    model,
    modules: est.selectedSvcs.map(s => s.name),
    price: est.total,
    date: RepairState.dateLabel,
    time: RepairState.timeSlot,
    name,
    phone,
    address: fullAddr,
    hub,
    status: 'Pickup Scheduled'
  };

  const repairs = window.DB.get('repairs', []);
  repairs.unshift(rec);
  window.DB.set('repairs', repairs);

  const quotes = window.DB.get('quotes', []);
  quotes.unshift({ id: rec.id, title: `${model} (${rec.modules.join(', ')})`, condition: `Doorstep Repair · ${rec.date} (${rec.time})`, price: rec.price, status: 'Pickup Booked', hub });
  window.DB.set('quotes', quotes);

  renderScheduledPickups();
  if (typeof renderDatabaseUI === 'function') renderDatabaseUI();
  toast(`Doorstep pickup scheduled for ${model} (${rec.date}, ${rec.time}) — ₹${rec.price.toLocaleString('en-IN')} pay after delivery!`);
  if (typeof launchConfetti === 'function') launchConfetti();
  const bar = document.getElementById('rep-scheduled-bar');
  if (bar) bar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function cancelScheduledPickup(id) {
  const repairs = window.DB.get('repairs', []).filter(r => r.id !== id);
  window.DB.set('repairs', repairs);
  const quotes = window.DB.get('quotes', []).filter(q => q.id !== id);
  window.DB.set('quotes', quotes);
  renderScheduledPickups();
  if (typeof renderDatabaseUI === 'function') renderDatabaseUI();
  toast('Scheduled pickup cancelled.');
}

function renderScheduledPickups() {
  const listEl = document.getElementById('rep-pickups-list');
  const cntEl = document.getElementById('rep-pickups-count');
  if (!listEl) return;
  const repairs = window.DB ? window.DB.get('repairs', []) : [];
  if (cntEl) cntEl.textContent = `${repairs.length} Active Pickup${repairs.length === 1 ? '' : 's'}`;
  if (!repairs.length) {
    listEl.innerHTML = `
      <div class="col-span-full p-5 rounded-2xl bg-slate-50 border border-dashed border-slate-200 text-center text-xs text-slate-500">
        No doorstep pickups scheduled yet. Configure your device modules, enter delivery details, pick a time slot, and click <strong>Book Insured Doorstep Pickup</strong>.
      </div>`;
    return;
  }
  const iconFor = d => d === 'laptop' ? 'fa-laptop' : (d === 'tablet' ? 'fa-tablet-screen-button' : 'fa-mobile-screen');
  listEl.innerHTML = repairs.map(r => `
    <div class="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 flex flex-col justify-between gap-3">
      <div class="space-y-1.5">
        <div class="flex items-start justify-between gap-2">
          <span class="inline-flex items-center gap-1.5 text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
            <i class="fa-solid ${iconFor(r.device)}"></i>${r.status || 'Scheduled'}
          </span>
          <span class="font-mono text-xs font-black text-[#A85B28]">₹${Number(r.price || 0).toLocaleString('en-IN')}</span>
        </div>
        <h4 class="font-bold text-xs sm:text-sm text-slate-900">${r.model}</h4>
        <p class="text-[11px] text-slate-600 line-clamp-2">${(r.modules || []).join(' · ')}</p>
      </div>
      <div class="pt-2 border-t border-slate-200/70 space-y-1 text-[11px] text-slate-500">
        <p><i class="fa-regular fa-clock text-[#A85B28] mr-1"></i><strong>${r.date}</strong> · ${r.time}</p>
        <p class="truncate"><i class="fa-solid fa-location-dot text-[#284139] mr-1"></i>${r.address || r.hub}</p>
        <div class="flex items-center justify-between pt-1">
          <span class="text-[10px] text-slate-400">${r.name} · ${r.phone}</span>
          <button onclick="cancelScheduledPickup('${r.id}')" class="text-[10px] font-bold text-red-600 hover:underline">Cancel</button>
        </div>
      </div>
    </div>
  `).join('');
}

/* ── INTERACTIVE 3D DOORSTEP REPAIR STAGE (Phone · Laptop · Tablet) ─────── */
const RepairStage3D = (function () {
  let renderer, scene, camera, root, raf = null;
  let host, canvas, labelHost;
  let _ready = false, currentType = null;
  let layerRecords = []; // { group, meshList, baseMaterials, keys:[], seatPos:[x,y,z], outPos:[x,y,z], curT:0, tgtT:0, anchor, label }
  let drag = { on: false, x: 0, y: 0, az: 0.35, el: 0.45 }, idle = 0;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const mkMat = (spec) => new THREE.MeshStandardMaterial(spec);
  const box = (w, h, d, spec) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mkMat(spec));

  function slab(w, h, d, r, spec) {
    const s = new THREE.Shape(), x = -w / 2, z = -d / 2;
    s.moveTo(x, z + r);
    s.lineTo(x, z + d - r); s.quadraticCurveTo(x, z + d, x + r, z + d);
    s.lineTo(x + w - r, z + d); s.quadraticCurveTo(x + w, z + d, x + w, z + d - r);
    s.lineTo(x + w, z + r); s.quadraticCurveTo(x + w, z, x + w - r, z);
    s.lineTo(x + r, z); s.quadraticCurveTo(x, z, x, z + r);
    const bevel = Math.min(0.04, h * 0.20);
    const g = new THREE.ExtrudeGeometry(s, { depth: h - bevel * 2, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 8 });
    g.rotateX(Math.PI / 2);
    g.translate(0, h / 2, 0);
    g.computeVertexNormals();
    return new THREE.Mesh(g, mkMat(spec));
  }

  function clearRoot() {
    if (!root) return;
    while (root.children.length) root.remove(root.children[0]);
    layerRecords = [];
    if (labelHost) labelHost.innerHTML = '';
  }

  function addLayer(keys, group, seatY, outY, anchorX, anchorZ) {
    group.position.set(0, seatY, 0);
    root.add(group);
    const meshList = [];
    group.traverse(obj => { if (obj.isMesh) meshList.push(obj); });
    const anchor = new THREE.Object3D();
    anchor.position.set(anchorX, 0.25, anchorZ || 0);
    group.add(anchor);
    const label = document.createElement('div');
    label.className = 'td-label';
    label.style.setProperty('--td-accent', '#A85B28');
    label.style.opacity = '0';
    label.innerHTML = '<span class="td-dot"></span><span class="td-stem"></span><span class="td-txt">' +
      '<span class="td-name"></span><span class="td-val"></span></span>';
    if (labelHost) labelHost.appendChild(label);
    layerRecords.push({ keys, group, meshList, seatY, outY, curT: 0, tgtT: 0, anchor, label, activeName: '', activePrice: '' });
  }

  const SHORT_LABELS = {
    screen: 'Display', glass: 'Front Glass', battery: 'Battery', port: 'Charging Port',
    board: 'Motherboard', water: 'Liquid Bath', camera: 'Camera', housing: 'Back Glass',
    lp_screen: 'Retina Lid', lp_battery: 'Battery', lp_kb: 'Keyboard Deck',
    lp_hinge: 'Chassis & Hinge', lp_board: 'Logic Board', lp_thermal: 'Thermal Fans',
    tb_screen: 'Display', tb_glass: 'Front Glass', tb_battery: 'Dual Battery',
    tb_port: 'USB-C Flex', tb_board: 'Logic Spine', tb_frame: 'CNC Frame'
  };

  function buildDevice(type) {
    clearRoot();
    currentType = type;
    if (type === 'laptop') {
      root.scale.set(0.54, 0.54, 0.54);
      const chassis = new THREE.Group();
      chassis.add(slab(22, 0.56, 15, 1.0, { color: 0x1E2924, metalness: 0.85, roughness: 0.30 }));
      addLayer(['lp_hinge'], chassis, 0.0, -5.8, 12.2, 0);

      const bat = new THREE.Group();
      [-4.6, 4.6].forEach(x => { const c = slab(8.2, 0.28, 5.8, 0.4, { color: 0x262C32, metalness: 0.30, roughness: 0.55 }); c.position.set(x, 0, 3.2); bat.add(c); });
      addLayer(['lp_battery'], bat, 0.18, -2.8, 12.2, 3.0);

      const board = new THREE.Group();
      const pcb = slab(19.5, 0.18, 7.2, 0.5, { color: 0x18376E, metalness: 0.25, roughness: 0.55 });
      pcb.position.set(0, 0, -3.2);
      board.add(pcb);
      const cpu = box(4.0, 0.14, 4.0, { color: 0xCFD8DC, metalness: 0.92, roughness: 0.22 });
      cpu.position.set(-4.0, 0.20, -3.2);
      board.add(cpu);
      addLayer(['lp_board'], board, 0.20, 0.2, 12.2, -3.0);

      const therm = new THREE.Group();
      const pipe = box(16.0, 0.12, 0.65, { color: 0xCA6D28, metalness: 0.95, roughness: 0.22 });
      pipe.position.set(0, 0.06, -3.2);
      therm.add(pipe);
      [-6.5, 6.5].forEach(x => { const fan = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 1.8, 0.20, 20), mkMat({ color: 0x1A2024, metalness: 0.5, roughness: 0.4 })); fan.position.set(x, 0.10, -3.2); therm.add(fan); });
      addLayer(['lp_thermal'], therm, 0.30, 3.2, 12.2, -3.2);

      const deck = new THREE.Group();
      deck.add(slab(21.8, 0.26, 14.8, 0.95, { color: 0x1B2620, metalness: 0.80, roughness: 0.32 }));
      const tp = box(7.0, 0.04, 4.5, { color: 0x26352E, metalness: 0.65, roughness: 0.25 }); tp.position.set(0, 0.27, 4.2); deck.add(tp);
      const keys = box(17.5, 0.08, 6.8, { color: 0x101512, metalness: 0.2, roughness: 0.75 }); keys.position.set(0, 0.28, -2.2); deck.add(keys);
      addLayer(['lp_kb'], deck, 0.54, 6.2, 12.2, 1.5);

      const lid = new THREE.Group();
      const hingeBar = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 14.0, 12), mkMat({ color: 0x151E19, metalness: 0.85, roughness: 0.3 }));
      hingeBar.rotation.z = Math.PI / 2;
      hingeBar.position.set(0, 0.0, -7.2);
      lid.add(hingeBar);
      const hinge = new THREE.Group();
      hinge.position.set(0, 0.0, -7.2);
      hinge.rotation.x = -1.85;
      const lidShell = slab(21.8, 0.30, 13.8, 0.95, { color: 0x1E2B25, metalness: 0.86, roughness: 0.25 });
      lidShell.position.set(0, 0, 6.9);
      hinge.add(lidShell);
      const scr = box(20.2, 0.06, 12.2, { color: 0x0A2028, metalness: 0.10, roughness: 0.18, emissive: 0x08222B, emissiveIntensity: 0.35 });
      scr.position.set(0, -0.02, 6.9);
      hinge.add(scr);
      lid.add(hinge);
      addLayer(['lp_screen'], lid, 0.78, 9.2, 12.2, -5.0);
    } else if (type === 'tablet') {
      root.scale.set(0.68, 0.68, 0.68);
      const chassis = new THREE.Group();
      chassis.add(slab(12.2, 0.50, 16.4, 0.95, { color: 0x4A4E50, metalness: 0.88, roughness: 0.30 }));
      addLayer(['tb_frame'], chassis, 0.0, -6.2, 7.2, 0);

      const port = new THREE.Group();
      const usb = box(2.2, 0.18, 1.2, { color: 0xE2B657, metalness: 0.95, roughness: 0.2 });
      usb.position.set(0, 0.09, 7.2);
      port.add(usb);
      addLayer(['tb_port'], port, 0.16, -3.2, 7.2, 7.0);

      const bat = new THREE.Group();
      [-3.5, 3.5].forEach(x => { const c = slab(3.6, 0.28, 12.8, 0.35, { color: 0x262C33, metalness: 0.30, roughness: 0.55 }); c.position.set(x, 0, 0); bat.add(c); });
      addLayer(['tb_battery'], bat, 0.16, -0.2, 7.2, 0);

      const board = new THREE.Group();
      board.add(slab(3.4, 0.16, 13.6, 0.35, { color: 0x18376E, metalness: 0.25, roughness: 0.56 }));
      const soc = box(2.1, 0.12, 2.1, { color: 0xCFD8DC, metalness: 0.94, roughness: 0.20 }); soc.position.set(0, 0.18, -1.5); board.add(soc);
      addLayer(['tb_board'], board, 0.22, 2.8, 7.2, -1.5);

      const disp = new THREE.Group();
      disp.add(slab(11.9, 0.12, 16.0, 0.85, { color: 0x050C0E, metalness: 0.10, roughness: 0.16, emissive: 0x0A2530, emissiveIntensity: 0.30 }));
      addLayer(['tb_screen'], disp, 0.46, 5.8, 7.2, 0);

      const glass = new THREE.Group();
      glass.add(slab(12.2, 0.10, 16.4, 0.90, { color: 0x101820, metalness: 0.65, roughness: 0.10, transparent: true, opacity: 0.88 }));
      addLayer(['tb_glass'], glass, 0.56, 8.8, 7.2, 0);
    } else {
      root.scale.set(0.76, 0.76, 0.76);
      const housing = new THREE.Group();
      housing.add(slab(7.2, 0.54, 14.6, 0.95, { color: 0x554C42, metalness: 0.88, roughness: 0.32 }));
      addLayer(['housing', 'water'], housing, 0.0, -6.2, 4.6, 0);

      const port = new THREE.Group();
      const sub = slab(4.8, 0.14, 1.4, 0.2, { color: 0x18376E, metalness: 0.3, roughness: 0.5 }); sub.position.set(0, 0, 5.8); port.add(sub);
      const usb = box(1.2, 0.16, 0.8, { color: 0xE3B85C, metalness: 0.95, roughness: 0.18 }); usb.position.set(0, 0.08, 6.4); port.add(usb);
      addLayer(['port'], port, 0.16, -3.6, 4.6, 5.8);

      const cam = new THREE.Group();
      const mod = slab(2.6, 0.26, 3.2, 0.5, { color: 0x0A0D11, metalness: 0.36, roughness: 0.44 }); mod.position.set(-1.7, 0, -4.8); cam.add(mod);
      [[-2.2, -5.5], [-2.2, -4.1], [-1.1, -4.8]].forEach(([cx, cz]) => {
        const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.28, 18), mkMat({ color: 0x123A63, metalness: 0.65, roughness: 0.08 }));
        lens.position.set(cx, 0.14, cz);
        cam.add(lens);
      });
      addLayer(['camera'], cam, 0.20, -1.0, 4.6, -4.8);

      const bat = new THREE.Group();
      const cell = slab(5.4, 0.30, 7.2, 0.3, { color: 0x343A42, metalness: 0.35, roughness: 0.52 }); cell.position.set(0, 0, 1.8); bat.add(cell);
      addLayer(['battery'], bat, 0.18, 1.6, 4.6, 1.8);

      const board = new THREE.Group();
      const pcb = slab(5.8, 0.16, 4.8, 0.25, { color: 0x18376E, metalness: 0.25, roughness: 0.58 }); pcb.position.set(0, 0, -3.5); board.add(pcb);
      const chip = box(1.8, 0.12, 1.8, { color: 0xCFD8DC, metalness: 0.92, roughness: 0.20 }); chip.position.set(-0.5, 0.18, -3.5); board.add(chip);
      addLayer(['board'], board, 0.24, 4.2, 4.6, -3.5);

      const disp = new THREE.Group();
      disp.add(slab(6.9, 0.12, 14.3, 0.85, { color: 0x050C0E, metalness: 0.10, roughness: 0.16, emissive: 0x0A2530, emissiveIntensity: 0.30 }));
      addLayer(['screen'], disp, 0.50, 6.8, 4.6, 0);

      const glass = new THREE.Group();
      glass.add(slab(7.16, 0.10, 14.56, 0.92, { color: 0x0E161E, metalness: 0.65, roughness: 0.12, transparent: true, opacity: 0.86 }));
      addLayer(['glass'], glass, 0.60, 9.4, 4.6, 0);
    }
  }

  function sync(selectedSvcs, brand, model) {
    if (!_ready) return;
    layerRecords.forEach(rec => {
      const matched = (selectedSvcs || []).find(s => rec.keys.includes(s.id));
      const isSelected = !!matched;
      rec.tgtT = (isSelected || RepairState.explodedAll) ? 1 : 0;
      rec.meshList.forEach(m => {
        if (!m.material) return;
        if (isSelected) {
          m.material.emissive = new THREE.Color(0xB86830);
          m.material.emissiveIntensity = 0.50;
        } else {
          m.material.emissive = new THREE.Color(0x000000);
          m.material.emissiveIntensity = 0.0;
        }
      });
      if (matched && rec.label) {
        const price = getRepairServicePrice(matched, brand, model);
        rec.activeName = SHORT_LABELS[matched.id] || matched.name;
        rec.activePrice = '₹' + price.toLocaleString('en-IN');
        rec.label.querySelector('.td-name').textContent = rec.activeName;
        rec.label.querySelector('.td-val').textContent = rec.activePrice;
      } else {
        rec.activeName = '';
      }
    });
  }

  function resize() {
    if (!renderer || !canvas || !host) return;
    const w = host.clientWidth || 340, h = host.clientHeight || 420;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = w < 480 ? 38 : 30;
    camera.updateProjectionMatrix();
  }

  function loop() {
    raf = requestAnimationFrame(loop);
    if (!drag.on) idle += 0.0025;
    const w = host ? host.clientWidth : 340, h = host ? host.clientHeight : 420;
    const isMob = w < 520;
    let anyActive = false;
    layerRecords.forEach(rec => {
      rec.curT = lerp(rec.curT, rec.tgtT, 0.12);
      if (rec.curT > 0.2) anyActive = true;
      rec.group.position.y = lerp(rec.seatY, rec.outY, rec.curT);
    });

    const baseR = currentType === 'laptop' ? (isMob ? 58 : 50) : (currentType === 'tablet' ? (isMob ? 48 : 42) : (isMob ? 42 : 36));
    const r = anyActive ? baseR * 1.18 : baseR;
    const az = drag.az + Math.sin(idle) * 0.07;
    const el = clamp(drag.el, 0.12, Math.PI / 2 - 0.1);
    camera.position.set(r * Math.sin(az) * Math.cos(el), r * Math.sin(el), r * Math.cos(az) * Math.cos(el));
    const lookX = anyActive ? (currentType === 'laptop' ? 5.0 : (currentType === 'tablet' ? 3.8 : 2.8)) : 0.6;
    const lookY = currentType === 'laptop' ? 2.6 : 1.4;
    camera.lookAt(lookX, lookY, 0);

    // Project active callouts into the open right-hand zone with vertical anti-collision spacing
    const visibleItems = [];
    layerRecords.forEach(rec => {
      if (!rec.label || !rec.activeName || rec.curT <= 0.25) {
        if (rec.label) rec.label.style.opacity = '0';
        return;
      }
      const v = new THREE.Vector3();
      rec.anchor.getWorldPosition(v);
      v.project(camera);
      if (v.z >= 1) { rec.label.style.opacity = '0'; return; }
      const minX = isMob ? w * 0.44 : w * 0.50;
      const maxX = w - (isMob ? 118 : 148);
      const sx = clamp((v.x * 0.5 + 0.5) * w, minX, Math.max(minX, maxX));
      const sy = clamp((-v.y * 0.5 + 0.5) * h, 26, h - 26);
      visibleItems.push({ rec, sx, sy });
    });

    visibleItems.sort((a, b) => a.sy - b.sy);
    const minGap = isMob ? 38 : 48;
    for (let i = 1; i < visibleItems.length; i++) {
      if (visibleItems[i].sy < visibleItems[i - 1].sy + minGap) {
        visibleItems[i].sy = visibleItems[i - 1].sy + minGap;
      }
    }
    if (visibleItems.length && visibleItems[visibleItems.length - 1].sy > h - 24) {
      let bottomY = h - 24;
      for (let i = visibleItems.length - 1; i >= 0; i--) {
        if (visibleItems[i].sy > bottomY) visibleItems[i].sy = bottomY;
        bottomY = visibleItems[i].sy - minGap;
      }
    }
    visibleItems.forEach(({ rec, sx, sy }) => {
      rec.label.style.opacity = '1';
      rec.label.style.transform = `translate(${sx.toFixed(1)}px,${sy.toFixed(1)}px) translate(0,-50%)`;
    });

    renderer.render(scene, camera);
  }

  function init() {
    host = document.getElementById('repair-stage-container');
    canvas = document.getElementById('repair-canvas');
    labelHost = document.getElementById('repair-labels');
    if (_ready) { resize(); return true; }
    if (!window.THREE || !host || !canvas) return false;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      if (THREE.sRGBEncoding !== undefined) renderer.outputEncoding = THREE.sRGBEncoding;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
    } catch (e) { return false; }

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xFFFFFF);
    root = new THREE.Group();
    scene.add(root);
    scene.add(new THREE.HemisphereLight(0xFFFBF2, 0xEAE7DF, 0.78));
    const key = new THREE.DirectionalLight(0xFFFAF0, 0.95); key.position.set(14, 22, 16); scene.add(key);
    const fill = new THREE.DirectionalLight(0x94B8D2, 0.35); fill.position.set(-16, 10, 10); scene.add(fill);
    camera = new THREE.PerspectiveCamera(32, 1, 0.1, 300);

    canvas.addEventListener('mousedown', e => { drag.on = true; drag.x = e.clientX; drag.y = e.clientY; }, { passive: true });
    window.addEventListener('mousemove', e => { if (!drag.on) return; drag.az -= (e.clientX - drag.x) * 0.008; drag.el = clamp(drag.el + (e.clientY - drag.y) * 0.008, 0.05, 1.3); drag.x = e.clientX; drag.y = e.clientY; }, { passive: true });
    window.addEventListener('mouseup', () => { drag.on = false; }, { passive: true });
    canvas.addEventListener('touchstart', e => { if (e.touches.length === 1) { drag.on = true; drag.x = e.touches[0].clientX; drag.y = e.touches[0].clientY; } }, { passive: true });
    canvas.addEventListener('touchmove', e => { if (!drag.on || e.touches.length !== 1) return; drag.az -= (e.touches[0].clientX - drag.x) * 0.008; drag.el = clamp(drag.el + (e.touches[0].clientY - drag.y) * 0.008, 0.05, 1.3); drag.x = e.touches[0].clientX; drag.y = e.touches[0].clientY; }, { passive: true });
    canvas.addEventListener('touchend', () => { drag.on = false; }, { passive: true });

    if (window.ResizeObserver) new ResizeObserver(() => resize()).observe(host);
    else window.addEventListener('resize', resize);

    buildDevice(RepairState.device || 'phone');
    resize();
    _ready = true;
    refreshRepairEstimate();
    raf = requestAnimationFrame(loop);
    return true;
  }

  function setDevice(type) {
    if (!_ready) { init(); return; }
    buildDevice(type);
    resize();
    refreshRepairEstimate();
  }

  return { get ready() { return _ready; }, init, setDevice, sync };
})();

function initRepairStage3D() {
  if (typeof RepairStage3D !== 'undefined') RepairStage3D.init();
}

function toggleRepair3DExplode() {
  RepairState.explodedAll = !RepairState.explodedAll;
  const btn = document.getElementById('rep-3d-toggle-btn');
  if (btn) {
    btn.innerHTML = RepairState.explodedAll
      ? '<i class="fa-solid fa-compress text-[#A85B28] mr-1"></i>Assemble View'
      : '<i class="fa-solid fa-layer-group text-[#A85B28] mr-1"></i>Explode View';
  }
  refreshRepairEstimate();
}

/* ═══════════════════════════════════════════════════════════════════════════
   12. FIREBASE AUTHENTICATION BOOTSTRAP
   ───────────────────────────────────────────────────────────────────────────
   The Firebase v10 SDK ships as ES modules only, so it is loaded with dynamic
   import() rather than a static `import` statement — that keeps this file a
   classic script and keeps every function above global for the inline
   onclick handlers in index.html.

   Runs after the synchronous body of this file, so window.toast(),
   window.DB, window.setCleanDefaultState() and the
   window.handleFirebaseUser* callbacks all exist by the time the auth state
   listener can fire.
   ═══════════════════════════════════════════════════════════════════════════ */
(async function initFirebase() {
  const FB = "https://www.gstatic.com/firebasejs/10.12.2";
  let initializeApp, getAnalytics, getAuth, signInWithPopup, GoogleAuthProvider, signOut, onAuthStateChanged;
  let getFirestore, doc, getDoc, setDoc, updateDoc, onSnapshot;

  try {
    ({ initializeApp }  = await import(`${FB}/firebase-app.js`));
    ({ getAnalytics }   = await import(`${FB}/firebase-analytics.js`));
    ({ getAuth, signInWithPopup, GoogleAuthProvider, signOut, onAuthStateChanged }
                        = await import(`${FB}/firebase-auth.js`));
    ({ getFirestore, doc, getDoc, setDoc, updateDoc, onSnapshot }
                        = await import(`${FB}/firebase-firestore.js`));
  } catch (e) {
    console.warn("Firebase SDK could not be loaded; continuing in local-only mode.", e);
    return;
  }

  // Your web app's Firebase configuration
  const firebaseConfig = {
    apiKey: "AIzaSyBamZiZ5GhrwdZ0qLxPYK9YfV5K904ySkk",
    authDomain: "resell-123.firebaseapp.com",
    projectId: "resell-123",
    storageBucket: "resell-123.firebasestorage.app",
    messagingSenderId: "862001352556",
    appId: "1:862001352556:web:8f245b0a19e31d4b70ad49",
    measurementId: "G-7KWHPMGMW3"
  };

  // Initialize Firebase
  const app = initializeApp(firebaseConfig);
  let analytics = null;
  try {
    analytics = getAnalytics(app);
  } catch (e) {}

  const auth = getAuth(app);
  const firestore = getFirestore(app);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  // Expose window.db compatible with db.collection(name).doc(id).get() / set()
  window.db = {
    instance: firestore,
    collection: (colName) => ({
      doc: (docId) => ({
        get: async () => {
          const snap = await getDoc(doc(firestore, colName, docId));
          return {
            exists: snap.exists(),
            data: () => snap.data() || {},
            id: snap.id
          };
        },
        set: async (data, options = {}) => {
          return await setDoc(doc(firestore, colName, docId), data, options);
        },
        update: async (data) => {
          return await updateDoc(doc(firestore, colName, docId), data);
        },
        onSnapshot: (callback) => {
          return onSnapshot(doc(firestore, colName, docId), (snap) => {
            callback({
              exists: snap.exists(),
              data: () => snap.data() || {},
              id: snap.id
            });
          });
        }
      })
    })
  };

  console.log("✓ Firebase Auth & Firestore successfully connected to project: resell-123");

  // Flush any pending changes that occurred before Firebase initialized
  const currentInitialUid = getActiveUID();
  if (window._pendingFirebaseChanges && Object.keys(window._pendingFirebaseChanges).length > 0) {
    for (const [k, v] of Object.entries(window._pendingFirebaseChanges)) {
      window.syncChangeToFirebase(k, v);
    }
    window._pendingFirebaseChanges = {};
  }
  if (window._pendingCartSync || S.cartItems.length > 0) {
    saveCartToFirebase();
  }

  // Hydrate all user state (cart, quotes, orders, addresses, profile) from Firebase
  loadAllUserDataFromFirebase(currentInitialUid);

  // Expose to window for global access
  window.FirebaseAuth = {
    auth,
    provider,
    signInWithGoogle: async () => {
      try {
        const result = await signInWithPopup(auth, provider);
        const user = result.user;
        window.currentUserUID = user.uid;
        window.handleFirebaseUserLogin(user);
        await loadCartFromFirebase(user.uid);
        // Sync current cart to newly logged in user
        if (S.cartItems.length > 0) {
          await saveCartToFirebase();
        }
        return user;
      } catch (error) {
        console.error("Firebase Google Auth Error:", error);
        if (error.code === 'auth/unauthorized-domain' || error.code === 'auth/popup-closed-by-user' || error.code === 'auth/configuration-not-found') {
          window.handleFirebaseAuthFallback(error);
        } else {
          window.toast("Auth error: " + error.message);
        }
        throw error;
      }
    },
    signOutUser: async () => {
      try {
        window.currentUserUID = null;
        await signOut(auth);
        window.handleFirebaseUserLogout();
      } catch (error) {
        console.error("Firebase SignOut Error:", error);
      }
    }
  };

  // Listen to Auth State Changes
  onAuthStateChanged(auth, async (user) => {
    if (user) {
      window.currentUserUID = user.uid;
      window.handleFirebaseUserLogin(user);
      await loadAllUserDataFromFirebase(user.uid);
      if (S.cartItems.length > 0) {
        await saveCartToFirebase();
        window.DB.set('cartItems', S.cartItems);
      }
    } else {
      window.currentUserUID = null;
      const existingUser = window.DB ? window.DB.get('user', null) : null;
      if (!existingUser || !existingUser.isLoggedIn) {
        window.setCleanDefaultState();
      }
      // Load device-level all user data if exists
      const guestUid = getActiveUID();
      await loadAllUserDataFromFirebase(guestUid);
    }
  });
})();
