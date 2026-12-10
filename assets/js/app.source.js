/** Owner application: only current pages; no captured template/runtime code. */
import * as g from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserRouter,Routes,Route,Navigate,Link as RouterLink,useLocation as Qt,useNavigate as va,useNavigationType} from 'react-router-dom';
import {HelmetProvider,Helmet as XA} from 'react-helmet-async';

/** Refresh always starts at the top of the page: the saved position for this
 * entry and any #section in the address are dropped before the first render.
 * Back/forward inside the site still return to where the visitor left off. */
try{
 const navType=performance.getEntriesByType('navigation')[0]?.type;
 // Preview panels re-open their frame as a fresh navigation instead of a real
 // reload. If this session already holds saved positions, that re-open is a
 // refresh too: drop the current entry's position and any #section together.
 // Back/forward document loads keep theirs (see README, detail refreshes).
 let prior=false;try{for(let i=0;i<sessionStorage.length;i++){const k=sessionStorage.key(i)||'';if(k.startsWith('lulazel-position-')){prior=true;break;}}}catch{}
 if(navType==='reload'||(navType==='navigate'&&prior)){
  history.scrollRestoration='manual';
  // React Router names the very first entry 'default' (it has no state key).
  sessionStorage.removeItem('lulazel-position-'+(history.state?.key||'default'));
  if(location.hash)history.replaceState(history.state,'',location.pathname+location.search);
  scrollTo(0,0);
 }
}catch{}
const Bn=LocalSiteHeader,zn=LocalSiteFooter;
/** Every page's canonical URL ends in a slash (/about/). Internal links point at that
 * exact address, so crawlers never meet /about, /about.html and /about/ as rivals. */
function localCanonicalHref(href){
 if(typeof href!=='string'||!href.startsWith('/')||href.startsWith('//'))return href;
 const cut=href.search(/[?#]/),path=cut<0?href:href.slice(0,cut),rest=cut<0?'':href.slice(cut);
 if(path==='/'||path.endsWith('/')||/\.[a-z0-9]+$/i.test(path))return href;
 return path+'/'+rest;
}
function localCanonicalTo(to){return to&&typeof to==='object'?{...to,pathname:localCanonicalHref(to.pathname)}:localCanonicalHref(to);}
const ve=g.forwardRef(function LocalLink(props,ref){return g.createElement(RouterLink,{...props,ref,to:localCanonicalTo(props.to)});});
function LocalRouteEffects(){
 const {pathname,search,hash,key}=Qt(),navigationType=useNavigationType(),previousPath=g.useRef(null);
 g.useLayoutEffect(()=>{
  const header=document.querySelector('.rhino-header');
  const measure=()=>document.documentElement.style.setProperty('--site-header-height',Math.ceil(header?.getBoundingClientRect().height||144)+'px');
  measure();
  const observer=typeof ResizeObserver==='function'?new ResizeObserver(measure):null;
  if(header)observer?.observe(header);
  window.addEventListener('resize',measure,{passive:true});
  return()=>{observer?.disconnect();window.removeEventListener('resize',measure);};
 },[pathname]);
 g.useLayoutEffect(()=>{
  if(previousPath.current!==null&&previousPath.current!==pathname){
   const main=document.getElementById('main');
   main?.setAttribute('tabindex','-1');main?.focus({preventScroll:true});
  }
  previousPath.current=pathname;
  const saved=navigationType==='POP'?LocalReadRoutePosition(key):null;
  const previousRestoration=history.scrollRestoration;
  history.scrollRestoration='manual';
  const place=()=>{
   if(saved){
    document.querySelectorAll('.pf-grid,.hm-project-previews').forEach((track,index)=>{track.scrollLeft=saved.tracks?.[index]||0;});
    window.scrollTo({top:saved.y,left:saved.x,behavior:'instant'});return;
   }
   let id='';try{id=decodeURIComponent(hash.slice(1));}catch{}
   const target=id?document.getElementById(id):null;
   if(target?.hasAttribute('data-scene-start'))window.scrollTo({top:Number(target.dataset.sceneStart),behavior:'instant'});
   else if(target)target.scrollIntoView({behavior:'instant',block:'start'});
   else window.scrollTo({top:0,behavior:'instant'});
  };
  place();
  document.documentElement.dataset.routeReady=pathname+search+hash;
  // One follow-up frame avoids retaining the old chapter's scroll position
  // while the replacement route and late image dimensions finish committing.
  const frame=requestAnimationFrame(place);
  let snapshot;
  const capture=()=>{snapshot={x:window.scrollX,y:window.scrollY,tracks:[...document.querySelectorAll('.pf-grid,.hm-project-previews')].map(track=>track.scrollLeft)};};
  capture();
  window.addEventListener('scroll',capture,true);
  const persist=()=>{localRoutePositions.set(key,snapshot);try{sessionStorage.setItem('lulazel-position-'+key,JSON.stringify(snapshot));}catch{}};
  window.addEventListener('pagehide',persist);
  return()=>{cancelAnimationFrame(frame);window.removeEventListener('scroll',capture,true);window.removeEventListener('pagehide',persist);persist();history.scrollRestoration=previousRestoration;};
 },[pathname,search,hash,key]);
 return null;
}
/** If a page throws while rendering, show a calm recovery screen instead of a
 * blank page. Navigating to another page clears it automatically. */
class LocalErrorBoundary extends g.Component{
 constructor(props){super(props);this.state={error:null};}
 static getDerivedStateFromError(error){return {error};}
 componentDidCatch(error){document.documentElement.dataset.routeReady='error';try{console.error('Page error:',error);}catch{}}
 componentDidUpdate(previous){if(previous.resetKey!==this.props.resetKey&&this.state.error)this.setState({error:null});}
 render(){
  if(!this.state.error)return this.props.children;
  const h=g.createElement;
  return h('main',{id:'main',className:'lz-error-page'},h('div',null,
   h('h1',null,'Something went wrong on this page.'),
   h('p',null,'It’s not you — this page hit a snag. Reload to try again, or head back home. If it keeps happening, let me know.'),
   h('div',{className:'lz-error-actions'},
    h('button',{type:'button',onClick:()=>location.reload()},'Reload page'),
    h('a',{href:'/'},'Go home'),
    h('a',{href:'/contact/'},'Contact me'))));
 }
}
function LocalGuardedRoutes({children}){const {pathname}=Qt();return g.createElement(LocalErrorBoundary,{resetKey:pathname},children);}
function LocalApplication(){
 const h=g.createElement;
 return h(g.Fragment,null,h(LocalSeo),h(LocalRouteEffects),
  h(LocalGuardedRoutes,null,h(Routes,null,
   h(Route,{path:'/',element:h(LocalHomePage)}),
   h(Route,{path:'/services',element:h(LocalServicesPage)}),
   h(Route,{path:'/services/:slug',element:h(LocalServicesPage)}),
   h(Route,{path:'/product-design-strategy',element:h(LocalServicesPage)}),
   h(Route,{path:'/portfolio',element:h(LocalPortfolioPage)}),
   h(Route,{path:'/project/:id',element:h(LocalProjectPage)}),
   h(Route,{path:'/pricing',element:h(LocalPricingPage)}),
   h(Route,{path:'/how-we-work',element:h(LocalHowWeWorkPage)}),
   h(Route,{path:'/industries/:slug',element:h(LocalIndustryPage)}),
   h(Route,{path:'/about',element:h(LocalAboutPage)}),
   h(Route,{path:'/contact',element:h(LocalContactPage)}),
   h(Route,{path:'/tools',element:h(LocalToolsPage)}),
   h(Route,{path:'/privacy',element:h(LocalPrivacyPage)}),
   ...Object.entries(localLegacyRoutes).filter(([path])=>path!=='/index.html').map(([path,to])=>h(Route,{key:path,path,element:h(Navigate,{to:localCanonicalTo(to),replace:true})})),
   h(Route,{path:'*',element:h(LocalNotFoundPage)}))),h(LocalBackToTop));
}
createRoot(document.getElementById('root')).render(
 g.createElement(HelmetProvider,null,g.createElement(BrowserRouter,null,g.createElement(LocalApplication))));
