/* ==========================================================================
   عامل الخدمة (Service Worker) — تطبيق «أفكاري وتذكيراتي»
   وظيفته:
   1) تخزين ملفات التطبيق (app shell) مسبقًا حتى يفتح التطبيق بدون إنترنت.
   2) عرض إشعارات التذكيرات، والتعامل مع أزرارها (تأجيل / تم).
   3) محاولة فحص التذكيرات في الخلفية (periodicSync) لما أندرويد يسمح.
   كل المسارات نسبية (بدون / في البداية) ليعمل من مجلد فرعي على GitHub Pages.
   ========================================================================== */

/* نسخة الكاش: ارفع هذا الرقم بعد كل تغيير */
var CACHE_VERSION = 'v5';

var CACHE_NAME = 'afkar-cache-' + CACHE_VERSION;

/* كاش منفصل لملفات Firebase من CDN، بيفضل موجود بين تحديثات التطبيق */
var FB_CACHE = 'afkar-fb';
var FB_PREFIX = 'https://www.gstatic.com/firebasejs/';

/* اسم قاعدة البيانات ونفس اسم المخزن المستخدم في index.html */
var DB_NAME = 'afkar-db';
var STORE_IDEAS = 'ideas';

/* ملفات التطبيق الأساسية التي تُخزَّن مسبقًا */
var SHELL_FILES = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon-180.png',
  './icons/favicon-64.png'
];

/* ---------- التثبيت: نزّل ملفات الواجهة واحفظها في الكاش ---------- */
self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(SHELL_FILES);
    }).then(function () {
      /* نفعّل النسخة الجديدة فورًا بدل انتظار إغلاق كل التبويبات */
      return self.skipWaiting();
    })
  );
});

/* ---------- التفعيل: احذف الكاشات القديمة وسيطر على الصفحات ---------- */
self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (names) {
      return Promise.all(names.map(function (name) {
        /* نحذف فقط كاشات هذا التطبيق، لأن النطاق قد يستضيف تطبيقات أخرى */
        if (name !== CACHE_NAME && name.indexOf('afkar-cache-') === 0) {
          return caches.delete(name);
        }
        return Promise.resolve(false);
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

/* ---------- الجلب: الكاش أولًا لملفات التطبيق ---------- */
self.addEventListener('fetch', function (event) {
  var request = event.request;

  /* لا نتدخل إلا في طلبات GET */
  if (request.method !== 'GET') { return; }

  var url;
  try { url = new URL(request.url); } catch (e) { return; }

  /* ملفات Firebase من CDN: الكاش أولًا عشان تشتغل أوفلاين بعد أول تحميل */
  if (request.url.indexOf(FB_PREFIX) === 0) {
    event.respondWith(
      caches.open(FB_CACHE).then(function (cache) {
        return cache.match(request).then(function (cached) {
          if (cached) { return cached; }
          return fetch(request).then(function (response) {
            if (response && response.ok) { cache.put(request, response.clone()); }
            return response;
          });
        });
      })
    );
    return;
  }

  /* موارد خارج نطاق موقعنا: نتركها للمتصفح */
  if (url.origin !== self.location.origin) { return; }

  /* طلبات فتح الصفحة: قدّم index.html من الكاش أولًا (بدون إنترنت) */
  if (request.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then(function (cached) {
        if (cached) { return cached; }
        return fetch(request).catch(function () {
          return caches.match('./index.html');
        });
      })
    );
    return;
  }

  /* بقية الملفات: الكاش أولًا، وإن لم توجد نطلبها من الشبكة ونحفظها */
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then(function (cached) {
      if (cached) { return cached; }
      return fetch(request).then(function (response) {
        if (response && response.ok && response.type === 'basic') {
          var copy = response.clone();
          caches.open(CACHE_NAME).then(function (cache) {
            cache.put(request, copy);
          });
        }
        return response;
      });
    })
  );
});

/* ==========================================================================
   التذكيرات
   ========================================================================== */

/* يفتح قاعدة بيانات التطبيق من داخل عامل الخدمة (بدون إنشاء نسخة جديدة) */
function openAppDb() {
  return new Promise(function (resolve, reject) {
    var req;
    try { req = indexedDB.open(DB_NAME); }
    catch (e) { reject(e); return; }
    req.onsuccess = function () {
      var db = req.result;
      if (!db.objectStoreNames.contains(STORE_IDEAS)) { reject(new Error('no-store')); return; }
      resolve(db);
    };
    req.onerror = function () { reject(req.error || new Error('db-open-failed')); };
  });
}

/* يقرأ كل الأفكار من المخزن */
function readIdeasFromDb() {
  return openAppDb().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE_IDEAS, 'readonly');
      var req = tx.objectStore(STORE_IDEAS).getAll();
      req.onsuccess = function () { resolve(req.result || []); };
      req.onerror = function () { reject(req.error); };
    });
  });
}

/* يعلّم التذكير إنه اتعرض إشعاره (عشان ميتكررش في نفس الميعاد) */
function markNotifiedInDb(db, idea) {
  return new Promise(function (resolve) {
    try {
      var tx = db.transaction(STORE_IDEAS, 'readwrite');
      idea.reminderNotifiedFor = idea.reminderAt;
      tx.objectStore(STORE_IDEAS).put(idea);
      tx.oncomplete = function () { resolve(true); };
      tx.onerror = function () { resolve(false); };
      tx.onabort = function () { resolve(false); };
    } catch (e) { resolve(false); }
  });
}

/* خيارات الإشعار: نفس الأزرار الثلاثة الموجودة في index.html */
function reminderOptions(idea) {
  var body = String(idea.text || '').replace(/\s+/g, ' ');
  if (body.length > 150) { body = body.slice(0, 150) + '…'; }
  return {
    body: body,
    tag: 'afkar-' + idea.id,
    icon: './icons/icon-192.png',
    badge: './icons/favicon-64.png',
    dir: 'rtl',
    lang: 'ar',
    vibrate: [180, 90, 180],
    requireInteraction: true,
    data: { ideaId: idea.id, whenMs: idea.reminderAt },
    actions: [
      { action: 'snooze10', title: 'تأجيل 10 دقائق' },
      { action: 'snooze60', title: 'تأجيل ساعة' },
      { action: 'done', title: 'تم' }
    ]
  };
}

/* فحص التذكيرات المستحقة من داخل عامل الخدمة (بيشتغل لما أندرويد يسمح) */
function checkDueInBackground() {
  var now = Date.now();
  return readIdeasFromDb().then(function (rows) {
    var due = rows.filter(function (r) {
      var alive = (!r.deletedAt);
      return alive && r.reminderAt && r.reminderState === 'pending' &&
        r.reminderAt <= now && r.reminderNotifiedFor !== r.reminderAt;
    });
    if (!due.length) { return 0; }
    return openAppDb().then(function (db) {
      return due.reduce(function (chain, idea) {
        return chain.then(function (n) {
          return self.registration.showNotification('تذكير', reminderOptions(idea))
            .then(function () { return markNotifiedInDb(db, idea); })
            .then(function () { return n + 1; })
            .catch(function () { return n; });
        });
      }, Promise.resolve(0));
    });
  }).catch(function () { return 0; });
}

/* فحص دوري في الخلفية: أندرويد بيحدد الميعاد، ومش مضمون على كل الأجهزة */
self.addEventListener('periodicsync', function (event) {
  if (event.tag === 'afkar-reminders') {
    event.waitUntil(checkDueInBackground());
  }
});

/* الضغط على الإشعار أو على أحد أزراره */
self.addEventListener('notificationclick', function (event) {
  var data = (event.notification && event.notification.data) || {};
  var ideaId = data.ideaId || '';
  var action = event.action || 'open';
  event.notification.close();

  event.waitUntil(new Promise(function (resolve) {
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      var target = null;
      var scopePath = '/';
      try { scopePath = new URL(self.registration.scope).pathname; } catch (e) { scopePath = '/'; }
      for (var i = 0; i < list.length; i++) {
        var c = list[i];
        var path = '/';
        try { path = new URL(c.url).pathname; } catch (e) { path = '/'; }
        if (path.indexOf(scopePath) === 0) { target = c; break; }
      }
      if (target) {
        return target.focus().then(function () {
          if (ideaId && action !== 'open') {
            target.postMessage({ type: 'afkar-reminder-action', action: action, ideaId: ideaId });
          }
        });
      }
      var url = './';
      if (ideaId && action !== 'open') {
        url += '?reminderAction=' + encodeURIComponent(action) + '&ideaId=' + encodeURIComponent(ideaId);
      }
      return self.clients.openWindow(url);
    }).then(function () { resolve(true); }).catch(function () { resolve(false); });
  }));
});
