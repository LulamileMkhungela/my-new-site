/** First-paint safety layer shared by every generated page.
 * - Thin progress bar while the app starts (pure CSS, hides on data-route-ready).
 * - Friendly message if the app fails to load, is unusually slow, or the
 *   visitor goes offline. Built with DOM APIs only (no innerHTML).
 * - Live-domain pages refuse to render inside another site's frame (clickjacking).
 * Everything runs from ONE inline script whose SHA-256 is allowlisted in the CSP. */
import {createHash} from 'node:crypto';

export const bootCss = `
#lz-progress{position:fixed;top:0;left:0;right:0;height:3px;z-index:2147483000;overflow:hidden;pointer-events:none;opacity:0;visibility:hidden;transition:opacity .35s,visibility 0s .4s}
html.js:not([data-route-ready]):not(.lz-load-failed) #lz-progress{opacity:1;visibility:visible;transition:none}
#lz-progress span{display:block;width:40%;height:100%;background:linear-gradient(90deg,transparent,#00ce7b 40%,#7dffc4);animation:lz-progress 1.1s cubic-bezier(.4,0,.2,1) infinite}
html[data-route-ready] #lz-progress span{animation:none}
@keyframes lz-progress{from{transform:translateX(-100%)}to{transform:translateX(260%)}}
@media (prefers-reduced-motion:reduce){#lz-progress span{width:100%;opacity:.55;animation:none}}
#lz-alert{position:fixed;left:50%;bottom:1.25rem;z-index:2147483001;display:flex;align-items:center;gap:.9rem;width:max-content;max-width:min(560px,calc(100% - 2rem));padding:.8rem .9rem .8rem 1.1rem;transform:translateX(-50%);background:#1b2833;border:1px solid #00ce7b66;border-radius:8px;box-shadow:0 18px 50px #0009;color:#eff5f7;font:500 .85rem/1.5 Poppins,'Poppins Fallback',system-ui,sans-serif}
#lz-alert.is-error{border-color:#ff8a7a99}
#lz-alert p{margin:0}
#lz-alert button{flex:none;min-height:40px;margin:0;padding:.45rem 1rem;border:0;border-radius:6px;background:#00ce7b;background-image:none;box-shadow:none;transform:none;color:#08251a;font:700 .8rem/1.2 Poppins,'Poppins Fallback',system-ui,sans-serif;cursor:pointer}
#lz-alert button:focus-visible{outline:2px solid #7dffc4;outline-offset:2px}
.lz-error-page{min-height:70vh;display:grid;place-items:center;padding:6rem 1.5rem;background:#151f29;color:#eff5f7;font-family:Poppins,'Poppins Fallback',system-ui,sans-serif;text-align:center}
.lz-error-page h1{margin:0 0 .8rem;font-size:clamp(1.6rem,4vw,2.4rem);font-weight:800;letter-spacing:-.03em}
.lz-error-page p{max-width:34rem;margin:0 auto 1.6rem;color:#b9cbd2;line-height:1.7}
.lz-error-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:.75rem}
.lz-error-actions a,.lz-error-actions button{min-height:46px;padding:.7rem 1.3rem;border:1px solid #00ce7b;border-radius:6px;background:transparent;color:#eff5f7;font:600 .85rem/1.4 Poppins,'Poppins Fallback',system-ui,sans-serif;text-decoration:none;cursor:pointer}
.lz-error-actions button{background:#00ce7b;color:#08251a}
`;

/** Runtime part (no template interpolation, so its hash is stable). */
const runtime = `(function(){var d=document,r=d.documentElement,failed=false;
try{if(window.top!==window.self&&/(^|\\.)lulazel\\.co\\.za$/.test(location.hostname))r.style.visibility='hidden';}catch(e){r.style.visibility='hidden';}
function box(msg,tone,actions){var b=d.getElementById('lz-alert');if(!b){b=d.createElement('div');b.id='lz-alert';b.setAttribute('role',tone==='is-error'?'alert':'status');(d.body||r).appendChild(b);}b.className=tone;b.textContent='';var p=d.createElement('p');p.textContent=msg;b.appendChild(p);(actions||[]).forEach(function(a){var x=d.createElement('button');x.type='button';x.textContent=a[0];x.addEventListener('click',a[1]);b.appendChild(x);});return b;}
function hide(tone){var b=d.getElementById('lz-alert');if(b&&(!tone||b.className===tone))b.remove();}
var reload=['Reload',function(){location.reload();}];
function fail(){if(failed)return;failed=true;r.classList.add('lz-load-failed');box('Something went wrong while loading this page. Check your connection and try again.','is-error',[reload]);}
addEventListener('error',function(e){var t=e.target;if(t&&t.tagName==='SCRIPT'&&/\\/assets\\/js\\//.test(t.src||''))fail();else if(!t||!t.tagName){if(!r.dataset.routeReady&&!/ResizeObserver/.test(e.message||''))fail();}},true);
setTimeout(function(){if(!r.dataset.routeReady&&!failed)box('This page is taking longer than usual to load.','is-slow',[reload]);},15000);
new MutationObserver(function(){if(r.dataset.routeReady)hide('is-slow');}).observe(r,{attributes:true,attributeFilter:['data-route-ready']});
addEventListener('offline',function(){box('You\\u2019re offline. This page stays readable; forms and links need a connection.','is-offline');});
addEventListener('online',function(){if(d.getElementById('lz-alert')&&d.getElementById('lz-alert').className==='is-offline'){box('Back online.','is-ok');setTimeout(function(){hide('is-ok');},2500);}});
})();`;

export function bootScript(redirectCode) {
  return "document.documentElement.classList.add('js');" + redirectCode + runtime;
}
export const sha256 = text => "'sha256-" + createHash('sha256').update(text, 'utf8').digest('base64') + "'";

/** Meta-delivered CSP (GitHub Pages cannot send headers). frame-ancestors is
 * header-only, so framing is handled by the boot script above. */
export function contentSecurityPolicy(inlineScript) {
  return [
    "default-src 'self'",
    "script-src 'self' " + sha256(inlineScript),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://usdgvwhhpqriqenjanpe.supabase.co",
    "font-src 'self'",
    "connect-src 'self' https://formspree.io",
    "form-action 'self' https://formspree.io",
    "media-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    'upgrade-insecure-requests'
  ].join('; ');
}
