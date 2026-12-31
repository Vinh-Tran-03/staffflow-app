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
  orientation: 'any',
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

// 4. Write Service Worker (network-first + external notification click & background check)
const swCode = `const CACHE_NAME = 'staffflow-ios-pwa-v0.0.18';
let sfConfig = { projectId: 'dtdmb1', userId: '', role: '' };
let lastSwChatPing = '';
let lastSwScheduleBc = '';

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

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'STAFFFLOW_SYNC_CONFIG') {
    if (data.projectId) sfConfig.projectId = data.projectId;
    if (typeof data.userId === 'string') sfConfig.userId = data.userId;
    if (typeof data.role === 'string') sfConfig.role = data.role;
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('./');
      return undefined;
    })
  );
});

async function checkBackgroundUpdates() {
  try {
    const base = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(sfConfig.projectId || 'dtdmb1') + '/databases/(default)/documents/system_config/';
    const chatRes = await fetch(base + 'latest_chat_broadcast');
    if (chatRes.ok) {
      const json = await chatRes.json();
      const f = json.fields || {};
      const pingId = (f.pingId && f.pingId.stringValue) || '';
      const senderId = (f.senderUserId && f.senderUserId.stringValue) || '';
      const isDirect = Boolean(f.isDirect && f.isDirect.booleanValue);
      const isCall = Boolean(f.isCall && f.isCall.booleanValue);
      const recipientId = (f.recipientUserId && f.recipientUserId.stringValue) || '';
      if (pingId && pingId !== lastSwChatPing) {
        const hadPrev = Boolean(lastSwChatPing);
        lastSwChatPing = pingId;
        const targeted = (!sfConfig.userId || senderId !== sfConfig.userId) && (!isDirect || !sfConfig.userId || recipientId === sfConfig.userId);
        if (hadPrev && targeted) {
          await self.registration.showNotification((f.title && f.title.stringValue) || 'StaffFlow', {
            body: (f.body && f.body.stringValue) || 'Bạn có tin nhắn hoặc cuộc gọi mới',
            icon: './apple-touch-icon.png',
            badge: './icon-192.png',
            tag: isCall ? 'staffflow-call' : 'staffflow-chat-' + pingId,
            renotify: true,
            requireInteraction: isCall,
            vibrate: isCall ? [500, 250, 500, 250, 500] : [220, 100, 220],
          });
        }
      }
    }
    const bcRes = await fetch(base + 'schedule_broadcast');
    if (bcRes.ok) {
      const json = await bcRes.json();
      const f = json.fields || {};
      const bcId = (f.broadcastId && f.broadcastId.stringValue) || '';
      const enabled = f.enabled ? Boolean(f.enabled.booleanValue) : true;
      if (bcId && bcId !== lastSwScheduleBc) {
        const hadPrev = Boolean(lastSwScheduleBc);
        lastSwScheduleBc = bcId;
        if (hadPrev && enabled) {
          await self.registration.showNotification((f.title && f.title.stringValue) || 'StaffFlow – Lịch mới', {
            body: (f.message && f.message.stringValue) || 'Quản lý vừa công bố lịch mới.',
            icon: './apple-touch-icon.png',
            badge: './icon-192.png',
            tag: 'staffflow-schedule-' + bcId,
            renotify: true,
          });
        }
      }
    }
  } catch (e) {}
}

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'staffflow-bg-check') {
    event.waitUntil(checkBackgroundUpdates());
  }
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

// 7. Generate self-contained WebRTC P2P Call Bridge (call.html) for Native Android/iOS WebView <-> Web/PWA
const callHtml = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <title>StaffFlow Call</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: #020617; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, sans-serif;
      display: flex; flex-direction: column; height: 100vh; overflow: hidden;
    }
    .stage { flex: 1; position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 16px; gap: 12px; }
    video#remoteVideo { width: 100%; height: 100%; object-fit: cover; border-radius: 14px; background: #0f172a; }
    video#localVideo {
      position: absolute; right: 16px; bottom: 16px; width: 100px; height: 136px;
      object-fit: cover; border-radius: 12px; border: 2px solid #38bdf8; transform: scaleX(-1); background: #020617;
    }
    .avatar {
      width: 96px; height: 96px; border-radius: 48px; background: #1e293b; border: 2px solid #38bdf8;
      display: flex; align-items: center; justify-content: center; font-size: 36px; font-weight: 800; color: #38bdf8;
    }
    .status { font-size: 14px; color: #94a3b8; text-align: center; }
    .controls { display: flex; justify-content: center; gap: 18px; padding: 14px; background: #0f172a; }
    button {
      border: none; border-radius: 999px; padding: 12px 18px; font-weight: 700; font-size: 13px;
      color: #fff; background: #1e293b; cursor: pointer;
    }
    button.active { background: #475569; }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <div class="stage" id="audioStage">
    <div class="avatar" id="peerInitial">SF</div>
    <div class="status" id="statusText">Đang khởi tạo âm thanh thời gian thực...</div>
  </div>
  <div class="stage hidden" id="videoStage">
    <video id="remoteVideo" autoplay playsinline></video>
    <video id="localVideo" autoplay playsinline muted></video>
  </div>
  <audio id="remoteAudio" autoplay playsinline></audio>
  <div class="controls">
    <button id="muteBtn">Tắt Micro</button>
    <button id="camBtn" class="hidden">Tắt Camera</button>
  </div>
  <script>
    (async function () {
      const qs = new URLSearchParams(window.location.search);
      const callId = qs.get('callId') || '';
      const role = qs.get('role') || 'caller';
      const mode = qs.get('mode') || 'audio';
      const projectId = qs.get('projectId') || 'dtdmb1';
      const peer = qs.get('peer') || 'StaffFlow';
      const docUrl = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(projectId) + '/databases/(default)/documents/call_sessions/' + encodeURIComponent(callId);

      const statusEl = document.getElementById('statusText');
      const peerInit = document.getElementById('peerInitial');
      const audioStage = document.getElementById('audioStage');
      const videoStage = document.getElementById('videoStage');
      const remoteVideo = document.getElementById('remoteVideo');
      const localVideo = document.getElementById('localVideo');
      const remoteAudio = document.getElementById('remoteAudio');
      const muteBtn = document.getElementById('muteBtn');
      const camBtn = document.getElementById('camBtn');

      peerInit.textContent = (peer.trim().slice(0, 2) || 'SF').toUpperCase();
      if (mode === 'video') {
        audioStage.classList.add('hidden');
        videoStage.classList.remove('hidden');
        camBtn.classList.remove('hidden');
      }

      if (!callId) {
        statusEl.textContent = 'Thiếu mã phòng cuộc gọi.';
        return;
      }

      let localStream = null;
      let muted = false;
      let camOff = false;
      const localCandidates = [];
      const seenRemoteCandidates = new Set();
      let remoteSdpApplied = false;

      async function patchFields(fields, mask) {
        const params = mask.map((m) => 'updateMask.fieldPaths=' + encodeURIComponent(m)).join('&');
        await fetch(docUrl + '?' + params, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields }),
        });
      }

      try {
        localStream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: mode === 'video' ? { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } : false,
        });
        if (mode === 'video') {
          localVideo.srcObject = localStream;
          localVideo.play().catch(() => {});
        }
      } catch (e) {
        statusEl.textContent = 'Vui lòng cấp quyền Micro/Camera để gọi điện (' + (e && e.message ? e.message : '') + ')';
        return;
      }

      muteBtn.onclick = () => {
        muted = !muted;
        localStream.getAudioTracks().forEach((t) => (t.enabled = !muted));
        muteBtn.textContent = muted ? 'Bật Micro' : 'Tắt Micro';
        muteBtn.classList.toggle('active', muted);
      };
      camBtn.onclick = () => {
        camOff = !camOff;
        localStream.getVideoTracks().forEach((t) => (t.enabled = !camOff));
        camBtn.textContent = camOff ? 'Bật Camera' : 'Tắt Camera';
        camBtn.classList.toggle('active', camOff);
      };

      const pc = new RTCPeerConnection({
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' },
          { urls: 'stun:stun2.l.google.com:19302' },
          { urls: 'stun:stun.cloudflare.com:3478' },
        ],
      });

      localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));

      let remoteStream = null;
      pc.ontrack = (ev) => {
        if (ev.streams && ev.streams[0]) {
          remoteStream = ev.streams[0];
        } else {
          if (!remoteStream) remoteStream = new MediaStream();
          if (!remoteStream.getTracks().some((t) => t.id === ev.track.id)) {
            remoteStream.addTrack(ev.track);
          }
        }
        if (mode === 'video') {
          remoteVideo.srcObject = remoteStream;
          remoteVideo.play().catch(() => {});
        } else {
          remoteAudio.srcObject = remoteStream;
          remoteAudio.play().catch(() => {});
        }
        statusEl.textContent = 'Đã kết nối thời gian thực';
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') statusEl.textContent = 'Đã kết nối thời gian thực';
        else if (pc.connectionState === 'connecting') statusEl.textContent = 'Đang kết nối...';
      };

      let flushTimer = null;
      pc.onicecandidate = (ev) => {
        if (!ev.candidate) return;
        localCandidates.push(JSON.stringify(ev.candidate.toJSON()));
        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = setTimeout(() => {
          const fieldName = role === 'caller' ? 'callerCandidates' : 'calleeCandidates';
          patchFields(
            { [fieldName]: { arrayValue: { values: localCandidates.map((c) => ({ stringValue: c })) } } },
            [fieldName]
          ).catch(() => {});
        }, 300);
      };

      if (role === 'caller') {
        statusEl.textContent = 'Đang đổ chuông...';
        const offer = await pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: mode === 'video',
        });
        await pc.setLocalDescription(offer);
        await patchFields({ offerSdp: { stringValue: JSON.stringify(offer) } }, ['offerSdp']);
      } else {
        statusEl.textContent = 'Đang nhận tín hiệu cuộc gọi...';
      }

      async function poll() {
        try {
          const res = await fetch(docUrl);
          if (!res.ok) return;
          const json = await res.json();
          const f = json.fields || {};
          if (role === 'callee' && !remoteSdpApplied && f.offerSdp && f.offerSdp.stringValue) {
            remoteSdpApplied = true;
            const offer = JSON.parse(f.offerSdp.stringValue);
            await pc.setRemoteDescription(new RTCSessionDescription(offer));
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            await patchFields(
              {
                answerSdp: { stringValue: JSON.stringify(answer) },
                status: { stringValue: 'connected' },
                answeredAt: { stringValue: new Date().toISOString() },
              },
              ['answerSdp', 'status', 'answeredAt']
            );
          }
          if (role === 'caller' && !remoteSdpApplied && f.answerSdp && f.answerSdp.stringValue) {
            remoteSdpApplied = true;
            const answer = JSON.parse(f.answerSdp.stringValue);
            await pc.setRemoteDescription(new RTCSessionDescription(answer));
          }
          if (pc.remoteDescription) {
            const remoteField = role === 'caller' ? f.calleeCandidates : f.callerCandidates;
            const values = (remoteField && remoteField.arrayValue && remoteField.arrayValue.values) || [];
            for (const item of values) {
              const raw = item.stringValue;
              if (!raw || seenRemoteCandidates.has(raw)) continue;
              try {
                await pc.addIceCandidate(new RTCIceCandidate(JSON.parse(raw)));
                seenRemoteCandidates.add(raw);
              } catch (e) {}
            }
          }
        } catch (e) {}
      }

      setInterval(poll, 1000);
      poll();
    })();
  </script>
</body>
</html>`;
fs.writeFileSync(path.join(DIST, 'call.html'), callHtml, 'utf8');
console.log('Prepared Universal iOS PWA & WebRTC call.html successfully in dist-web/');

