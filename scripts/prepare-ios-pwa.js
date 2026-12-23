const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist-web');
const ICON_SRC = path.join(ROOT, 'assets', 'icon.png');

if (!fs.existsSync(DIST)) {
  console.error('dist-web folder not found. Run `npx expo export --platform web --output-dir dist-web` first.');
  process.exit(1);
}

// 1. Copy app icons for iOS Home Screen & PWA manifest
if (fs.existsSync(ICON_SRC)) {
  fs.copyFileSync(ICON_SRC, path.join(DIST, 'apple-touch-icon.png'));
  fs.copyFileSync(ICON_SRC, path.join(DIST, 'icon-192.png'));
  fs.copyFileSync(ICON_SRC, path.join(DIST, 'icon-512.png'));
}

// 2. Disable Jekyll on GitHub Pages so `_expo/` directory is served properly!
fs.writeFileSync(path.join(DIST, '.nojekyll'), '', 'utf8');

// 3. Write Web App Manifest (works across all iOS 12–18+, Android, and Desktop browsers)
const manifest = {
  name: 'StaffFlow – Quản lý Lịch & Chấm công',
  short_name: 'StaffFlow',
  description: 'Ứng dụng quản lý lịch làm việc, chấm công khuôn mặt FaceNet512 và nhân sự thời vụ.',
  start_url: './',
  scope: './',
  display: 'standalone',
  orientation: 'portrait',
  background_color: '#F8FAFC',
  theme_color: '#1D4ED8',
  icons: [
    { src: './icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
    { src: './icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
  ],
};
fs.writeFileSync(
  path.join(DIST, 'manifest.webmanifest'),
  JSON.stringify(manifest, null, 2),
  'utf8'
);

// 4. Write lightweight Service Worker (network-first so updates appear immediately)
const swCode = `const CACHE_NAME = 'staffflow-ios-pwa-v0.0.9';
self.addEventListener('install', (event) => {
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    fetch(event.request)
      .then((resp) => {
        const clone = resp.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
        return resp;
      })
      .catch(() => caches.match(event.request))
  );
});
`;
fs.writeFileSync(path.join(DIST, 'sw.js'), swCode, 'utf8');

// 5. Rewrite root-relative `/assets/` inside exported JS bundles so GitHub Pages subpath works 100%
const jsDir = path.join(DIST, '_expo', 'static', 'js', 'web');
if (fs.existsSync(jsDir)) {
  for (const file of fs.readdirSync(jsDir)) {
    if (!file.endsWith('.js')) continue;
    const full = path.join(jsDir, file);
    let content = fs.readFileSync(full, 'utf8');
    content = content.replace(/"\/assets\//g, '"./assets/');
    content = content.replace(/"\/_expo\//g, '"./_expo/');
    fs.writeFileSync(full, content, 'utf8');
  }
}

// 6. Enhance index.html with full iOS Universal PWA tags + Smart Auto-Detect Installer
const indexPath = path.join(DIST, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');

html = html
  .replace(/href="\/favicon\.ico"/g, 'href="./favicon.ico"')
  .replace(/src="\/_expo\//g, 'src="./_expo/')
  .replace(
    /<meta name="viewport"[^>]*>/i,
    '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />'
  );

const iosHeadTags = `
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="default" />
    <meta name="apple-mobile-web-app-title" content="StaffFlow" />
    <meta name="theme-color" content="#1D4ED8" />
    <link rel="apple-touch-icon" sizes="180x180" href="./apple-touch-icon.png" />
    <link rel="manifest" href="./manifest.webmanifest" />
    <style>
      * { scrollbar-width: thin; scrollbar-color: #94A3B8 #F1F5F9; }
      ::-webkit-scrollbar { width: 8px; height: 8px; }
      ::-webkit-scrollbar-track { background: #F1F5F9; border-radius: 999px; }
      ::-webkit-scrollbar-thumb { background: #94A3B8; border-radius: 999px; }
      ::-webkit-scrollbar-thumb:hover { background: #64748B; }
    </style>
`;

html = html.replace('</head>', `${iosHeadTags}</head>`);

const smartIosInstallerScript = `
    <div id="sf-ios-installer" style="display:none;position:fixed;left:12px;right:12px;bottom:14px;z-index:99999;background:#FFFFFF;border:1.5px solid #BFDBFE;border-radius:18px;padding:14px 16px;box-shadow:0 12px 32px rgba(15,23,42,0.22);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0F172A;max-width:440px;margin:0 auto;">
      <div style="display:flex;align-items:center;gap:12px;">
        <img src="./apple-touch-icon.png" alt="StaffFlow" style="width:48px;height:48px;border-radius:12px;border:1px solid #E2E8F0;flex-shrink:0;" />
        <div style="flex:1;min-width:0;">
          <div style="font-size:15px;font-weight:800;color:#1E3A8A;">Cài đặt StaffFlow cho iOS</div>
          <div id="sf-ios-subtitle" style="font-size:12px;color:#475569;margin-top:2px;">Tự động tương thích mọi phiên bản iOS • Không hết hạn 7 ngày</div>
        </div>
        <button id="sf-ios-close" type="button" style="border:none;background:#F1F5F9;color:#475569;width:28px;height:28px;border-radius:999px;font-size:15px;font-weight:700;cursor:pointer;">✕</button>
      </div>
      <div id="sf-ios-steps" style="margin-top:10px;padding:10px 12px;background:#EFF6FF;border-radius:12px;font-size:12.5px;line-height:1.55;color:#1E293B;"></div>
      <div id="sf-ios-actions" style="margin-top:10px;display:flex;gap:8px;"></div>
    </div>
    <script>
      (function () {
        if ('serviceWorker' in navigator) {
          window.addEventListener('load', function () {
            navigator.serviceWorker.register('./sw.js').catch(function () {});
          });
        }

        var ua = navigator.userAgent || '';
        var isNativeWrapper = window.location.search.indexOf('ios_native=1') !== -1;
        var isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
        var isStandalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
        if (!isIOS || isStandalone || isNativeWrapper) return;

        var dismissed = false;
        try { dismissed = sessionStorage.getItem('sf_ios_banner_closed') === '1'; } catch (e) {}
        if (dismissed) return;

        var vMatch = ua.match(/OS (\\d+)[_.](\\d+)/i);
        var iosVer = vMatch ? ('iOS ' + vMatch[1] + '.' + vMatch[2]) : 'iOS / iPadOS';
        var isInAppBrowser = /Zalo|FBAN|FBAV|Messenger|Instagram|Line|CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);

        var box = document.getElementById('sf-ios-installer');
        var sub = document.getElementById('sf-ios-subtitle');
        var steps = document.getElementById('sf-ios-steps');
        var actions = document.getElementById('sf-ios-actions');
        var closeBtn = document.getElementById('sf-ios-close');

        if (!box || !sub || !steps || !actions) return;

        sub.textContent = 'Đã nhận dạng: ' + iosVer + ' • Cài không giới hạn, không cần Apple ID';

        if (isInAppBrowser) {
          steps.innerHTML =
            '<b>Bạn đang mở trong trình duyệt phụ (Zalo / Chrome / Facebook).</b><br/>' +
            'Để cài thành ứng dụng iOS không giới hạn:<br/>' +
            '1. Bấm nút <b>Sao chép đường dẫn</b> bên dưới.<br/>' +
            '2. Mở trình duyệt <b>Safari</b> trên iPhone và dán đường dẫn.<br/>' +
            '3. Bấm nút <b>Chia sẻ (↑)</b> → <b>Thêm vào Màn hình chính</b>.';
          actions.innerHTML =
            '<button id="sf-copy-url" type="button" style="flex:1;padding:10px;border:none;border-radius:10px;background:#1D4ED8;color:#FFFFFF;font-weight:700;font-size:13px;cursor:pointer;">Sao chép đường dẫn để mở bằng Safari</button>';
          var copyBtn = document.getElementById('sf-copy-url');
          if (copyBtn) {
            copyBtn.onclick = function () {
              if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(window.location.href).then(function () {
                  copyBtn.textContent = '✓ Đã sao chép! Hãy dán vào Safari';
                  copyBtn.style.background = '#15803D';
                });
              } else {
                window.prompt('Sao chép đường dẫn này và mở bằng Safari:', window.location.href);
              }
            };
          }
        } else {
          steps.innerHTML =
            '<b>Cài đặt ngay trong 5 giây (không hết hạn 7 ngày):</b><br/>' +
            '1. Bấm biểu tượng <b>Chia sẻ (□↑)</b> ở thanh dưới cùng Safari.<br/>' +
            '2. Kéo xuống chọn <b>"Thêm vào Màn hình chính"</b> (Add to Home Screen).<br/>' +
            '3. Bấm <b>"Thêm"</b> để xuất hiện biểu tượng <b>StaffFlow</b> trên iPhone.';
          actions.innerHTML =
            '<button id="sf-ok-btn" type="button" style="flex:1;padding:9px;border:none;border-radius:10px;background:#1D4ED8;color:#FFFFFF;font-weight:700;font-size:13px;cursor:pointer;">Đã hiểu</button>';
          var okBtn = document.getElementById('sf-ok-btn');
          if (okBtn) {
            okBtn.onclick = function () {
              box.style.display = 'none';
              try { sessionStorage.setItem('sf_ios_banner_closed', '1'); } catch (e) {}
            };
          }
        }

        if (closeBtn) {
          closeBtn.onclick = function () {
            box.style.display = 'none';
            try { sessionStorage.setItem('sf_ios_banner_closed', '1'); } catch (e) {}
          };
        }

        box.style.display = 'block';
      })();
    </script>
`;

html = html.replace('</body>', `${smartIosInstallerScript}</body>`);
fs.writeFileSync(indexPath, html, 'utf8');
console.log('Prepared Universal iOS PWA successfully in dist-web/');
