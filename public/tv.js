// TV receiver. Shows the host's picture: WebRTC video when the TV's browser can do it,
// otherwise a stream of JPEG frames over the WebSocket.
// Written in conservative JavaScript on purpose: smart-TV browsers often run old engines.

(function () {
  'use strict';

  var VIDEO_TIMEOUT_MS = 9000;
  var video = document.getElementById('video');
  var img = document.getElementById('img');
  var statusBox = document.getElementById('status');
  var statusText = document.getElementById('status-text');
  var badge = document.getElementById('badge');

  var forceJpeg = /[?&]mode=mjpeg/.test(location.search) || typeof RTCPeerConnection === 'undefined';
  var mode = forceJpeg ? 'mjpeg' : 'webrtc';
  var ws = null;
  var pc = null;
  var watchdog = null;
  var lastUrl = null;
  var hostOnline = false;

  function setStatus(text) {
    if (text) {
      statusText.textContent = text;
      statusBox.className = '';
    } else {
      statusBox.className = 'hidden';
    }
  }

  function send(msg) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  function closePeer() {
    if (pc) {
      try { pc.close(); } catch (e) {}
      pc = null;
    }
    clearTimeout(watchdog);
  }

  function switchToJpeg(reason) {
    if (mode === 'mjpeg') return;
    if (window.console) console.log('Switching to picture stream:', reason);
    mode = 'mjpeg';
    closePeer();
    video.style.display = 'none';
    send({ type: 'mjpeg' });
  }

  function onSignal(data) {
    if (mode !== 'webrtc' || !data) return;
    if (data.sdp && data.sdp.type === 'offer') {
      closePeer();
      pc = new RTCPeerConnection({ iceServers: [] });
      pc.onicecandidate = function (e) {
        if (e.candidate) send({ type: 'signal', data: { candidate: e.candidate } });
      };
      pc.ontrack = function (e) {
        var s = e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]);
        if (video.srcObject !== s) video.srcObject = s;
        var p = video.play();
        if (p && p.catch) p.catch(function () {});
      };
      pc.onconnectionstatechange = function () {
        if (pc && pc.connectionState === 'failed') switchToJpeg('connection failed');
      };
      var thisPc = pc;
      pc.setRemoteDescription(data.sdp)
        .then(function () { return thisPc.createAnswer(); })
        .then(function (answer) { return thisPc.setLocalDescription(answer); })
        .then(function () { send({ type: 'signal', data: { sdp: thisPc.localDescription } }); })
        .catch(function (err) { switchToJpeg('negotiation error: ' + err); });

      // If no picture arrives in time (blocked ports, unresolvable .local addresses), fall back.
      clearTimeout(watchdog);
      watchdog = setTimeout(function () {
        if (mode === 'webrtc' && !(video.videoWidth > 0 && !video.paused)) switchToJpeg('no video after timeout');
      }, VIDEO_TIMEOUT_MS);
    } else if (data.candidate && pc) {
      pc.addIceCandidate(data.candidate).catch(function () {});
    }
  }

  function onFrame(blob) {
    if (mode !== 'mjpeg') return;
    var url = URL.createObjectURL(blob);
    img.onload = function () {
      if (lastUrl) URL.revokeObjectURL(lastUrl);
      lastUrl = url;
    };
    img.src = url;
    img.style.display = 'block';
    setStatus('');
  }

  video.addEventListener('playing', function () {
    clearTimeout(watchdog);
    setStatus('');
  });

  function connect() {
    var proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(proto + '://' + location.host + '/ws?role=tv' + (mode === 'mjpeg' ? '&mode=mjpeg' : ''));
    ws.binaryType = 'blob';
    ws.onmessage = function (e) {
      if (typeof e.data !== 'string') return onFrame(e.data);
      var msg;
      try { msg = JSON.parse(e.data); } catch (err) { return; }
      if (msg.type === 'welcome' || msg.type === 'host') {
        hostOnline = msg.type === 'welcome' ? msg.hostOnline : msg.online;
        if (!hostOnline) {
          setStatus('Waiting for the host. Open ' + location.host + '/host on the host phone.');
        } else {
          setStatus('Connecting to the room…');
        }
      } else if (msg.type === 'signal') {
        onSignal(msg.data);
      }
    };
    ws.onclose = function () {
      closePeer();
      setStatus('Lost the connection to the server. Retrying…');
      setTimeout(connect, 2000);
    };
  }

  function updateBadge() {
    badge.textContent = mode === 'mjpeg' ? 'picture stream' : '';
  }
  setInterval(updateBadge, 2000);

  // Any remote/keyboard/click goes fullscreen where the browser allows it.
  function goFullscreen() {
    var el = document.documentElement;
    var fn = el.requestFullscreen || el.webkitRequestFullscreen;
    if (fn && !document.fullscreenElement && !document.webkitFullscreenElement) {
      try { fn.call(el); } catch (e) {}
    }
  }
  document.addEventListener('click', goFullscreen);
  document.addEventListener('keydown', goFullscreen);

  if (mode === 'mjpeg') video.style.display = 'none';
  connect();
})();
