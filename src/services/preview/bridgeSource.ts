/**
 * Preview Bridge Source（v1.23.0 · shared bridge module）:
 * وحدة الجسر المشتركة — نص سكربت الالتقاط يُحقن في صفحات المعاينة عبر مسارين:
 *  - srcdoc（webPreview.ts · WebKit/file:// fallback）؛
 *  - Service Worker（sw.ts · خادم المعاينة الحقيقي — يحقنه في HTML المُقدَّم）.
 * البروتوكول واحد (postMessage → parent, source:'gemo-preview') فيكون
 * runPreviewOnce / لوحة المشروع / شريط الكونسول مستهلكين بلا تعديل.
 *
 * المعاملات تُدرج قيمًا حرفية (JSON.stringify) — لا تنسيق سلاسل خام.
 */

export type BridgeOptions = {
  runId: string
  maxMessageText?: number
  viewportW?: number
  viewportH?: number
}

export const buildBridgeSource = ({
  runId,
  maxMessageText = 500,
  viewportW = 900,
  viewportH = 640,
}: BridgeOptions): string => `<script>
(function(){
  var RUN_ID = ${JSON.stringify(runId)};
  var send = function(type, payload){
    try { parent.postMessage(Object.assign({ source: 'gemo-preview', type: type, runId: RUN_ID }, payload || {}), '*'); } catch (e) {}
  };
  var clip = function(text, max){ text = String(text); return text.length > max ? text.slice(0, max) + '…' : text; };
  ['log','info','warn','error'].forEach(function(level){
    var original = console[level] ? console[level].bind(console) : function(){};
    console[level] = function(){
      var parts = [];
      for (var i = 0; i < arguments.length; i += 1) {
        var a = arguments[i];
        try { parts.push(typeof a === 'object' ? JSON.stringify(a) : String(a)); } catch (e) { parts.push(String(a)); }
      }
      send('log', { level: level, text: clip(parts.join(' '), ${maxMessageText}) });
      original.apply(null, arguments);
    };
  });
  window.addEventListener('error', function(event){
    send('log', { level: 'error', text: clip((event.message || 'Script error') + (event.filename ? ' @ ' + event.filename.split('/').pop() + ':' + event.lineno : ''), ${maxMessageText}) });
  });
  window.addEventListener('unhandledrejection', function(event){
    var reason = event.reason;
    send('log', { level: 'error', text: clip('Unhandled promise rejection: ' + (reason && reason.message ? reason.message : String(reason)), ${maxMessageText}) });
  });
  function stats(){
    try {
      var body = document.body;
      if (!body) { return null; }
      var text = (body.innerText || '').trim();
      return {
        elements: body.querySelectorAll('*').length,
        textLength: text.length,
        images: document.images ? document.images.length : 0,
        links: document.querySelectorAll('a[href]').length,
        canvases: document.querySelectorAll('canvas').length,
        blank: text.length < 12 && body.querySelectorAll('img,canvas,svg,video').length === 0,
        title: clip(document.title || '', 120)
      };
    } catch (e) { return null; }
  }
  function ready(){
    send('ready', { stats: stats() });
  }
  function loaded(){ send('loaded', {}); }
  if (document.readyState === 'complete') {
    setTimeout(function(){ ready(); loaded(); }, 40);
  } else {
    document.addEventListener('DOMContentLoaded', function(){ setTimeout(ready, 40); });
    window.addEventListener('load', function(){ loaded(); });
  }
  window.addEventListener('message', function(event){
    var data = event.data;
    if (!data || data.source !== 'gemo-preview-host' || data.runId !== RUN_ID) { return; }
    if (data.type === 'snap') { snap(); }
    if (data.type === 'stats') { send('stats', { stats: stats() }); }
  });
  function snap(){
    var settle = [document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()];
    var imgs = document.images ? Array.prototype.slice.call(document.images) : [];
    imgs.forEach(function(img){
      if (!img.complete && img.src) {
        settle.push(new Promise(function(resolve){
          img.addEventListener('load', function(){ resolve(); }, { once: true });
          img.addEventListener('error', function(){ resolve(); }, { once: true });
          setTimeout(resolve, 2500);
        }));
      }
    });
    Promise.race([Promise.all(settle), new Promise(function(resolve){ setTimeout(resolve, 3000); })]).then(function(){
      requestAnimationFrame(function(){
        requestAnimationFrame(function(){
          setTimeout(actuallySnap, 120);
        });
      });
    });
  }
  function actuallySnap(){
    try {
      var w = Math.max(document.documentElement.clientWidth, window.innerWidth || ${viewportW});
      var h = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0, ${viewportH});
      w = Math.min(w, 1280); h = Math.min(h, 1600);
      var clone = document.documentElement.cloneNode(true);
      clone.querySelectorAll('script').forEach(function(el){ el.remove(); });
      var xml = new XMLSerializer().serializeToString(clone);
      var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '">' +
        '<foreignObject width="100%" height="100%">' + xml + '</foreignObject></svg>';
      send('screenshot-svg', { svg: svg, width: w, height: h });
    } catch (e) {
      send('screenshot', { error: 'snap failed: ' + (e && e.message ? e.message : String(e)) });
    }
  }
})();
</script>`
