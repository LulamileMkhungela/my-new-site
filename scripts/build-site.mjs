import vm from 'node:vm';
/** Build the owner's current UI from local sources and npm dependencies. */
import fs from 'node:fs';
import path from 'node:path';
import {build,transform} from 'esbuild';
import {PurgeCSS} from 'purgecss';
import { createHash } from 'node:crypto';
import {bootScript,bootCss,contentSecurityPolicy} from './boot.mjs';
import {publicationConfig,seoRoutes,seoHead,prerender,structuredData,escapeHtml,canonicalPath} from './publication.mjs';
const root = path.resolve(import.meta.dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const write = (p, text) => {
  fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
  fs.writeFileSync(path.join(root, p), text);
};
const site=JSON.parse(read('assets/js/site.content.json'));
const tools=JSON.parse(read('assets/js/tools.content.json'));
const catalogue = JSON.parse(read('assets/js/services.catalogue.json'));
const strategyServices = JSON.parse(read('assets/js/strategy.services.json'));
let vectorSource = '';
for (const scene of fs.readdirSync(path.join(root,'assets/img/home')).filter(file=>file.endsWith('.svg')).sort().map(file=>file.slice(0,-4))) {
  const svg = read(`assets/img/home/${scene}.svg`);
  vectorSource += svg;
  if (!svg.includes('<svg') || svg.includes('<image')) throw new Error('Expected a self-contained SVG scene: '+scene);
}
for(const scene of ['contact-conversation']){
  const svg=read('assets/img/home/'+scene+'.svg');
  if(!svg.includes('<svg')||svg.includes('<image'))throw new Error('Expected a self-contained SVG scene: '+scene);
  vectorSource+=svg;
}
const homeArtworkVersion = createHash('sha256').update(vectorSource).digest('hex').slice(0,10);
const portfolioCategories = JSON.parse(read('assets/js/portfolio.categories.json'));
const homeContent = JSON.parse(read('assets/js/home.content.json'));
const portfolioProjects = JSON.parse(read('assets/js/portfolio.projects.json'));
const publication=publicationConfig(root);
const seo=seoRoutes(publication,catalogue,strategyServices,portfolioProjects,site);
// Evaluate the page's own FAQ builder so structured data matches visible answers.
const faqBuilder=vm.runInNewContext(read('assets/js/hybrid.source.js')+'\n'+read('assets/js/services.source.js')+'\n;({faq:localServiceFaq,rand:localRand})',{g:{},localSiteContent:site,localServiceCatalogue:catalogue,localStrategyServices:strategyServices});
const serviceFaqs=Object.fromEntries([...catalogue.services,...strategyServices].map(service=>{const path=service.path||'/services/'+service.slug;return [path,faqBuilder.faq(service,site.pricing.packages.find(item=>item.path===path))];}));
const schemaContent={site,services:[...catalogue.services,...strategyServices].map(service=>service.title),serviceFaqs};
for(const [route,meta]of Object.entries(seo))meta.schema=structuredData(publication,route,meta,schemaContent);
for (const project of portfolioProjects) {
  if (!project.categories.every(id=>portfolioCategories.some(category=>category.id===id&&id!=='all'))) throw new Error('Unknown project category: '+project.id);
  if (project.type==='coming-soon' && (project.href || project.details)) throw new Error('Coming-soon projects must not link out: '+project.id);
  if (project.promptTier==='premium' && (project.details?.prompt || project.prompt)) throw new Error('Premium prompt text must not ship: '+project.id);
  if (project.promptTier==='free' && (!project.details?.prompt || !fs.existsSync(path.join(root,project.details.promptDownload)))) throw new Error('Free prompt text/download required: '+project.id);

  for (const image of [project.image,project.previewImage,...(project.details?.gallery||[]).map(item=>item.src)].filter(Boolean)) {
    if (!image.startsWith('/assets/img/portfolio/') || !fs.existsSync(path.join(root,image))) throw new Error('Missing owner image: '+image);
  }
}
const legacyRoutes=JSON.parse(read('assets/js/legacy.routes.json'));
const renderData={localPublication:publication,localSeoRoutes:seo,localServiceCatalogue:catalogue,localStrategyServices:strategyServices,localPortfolioCategories:portfolioCategories,localPortfolioProjects:portfolioProjects,localSiteContent:site,localToolsContent:tools,localHomeContent:homeContent,localHomeArtworkVersion:homeArtworkVersion,localLegacyRoutes:legacyRoutes};
const pageSource=['services','hybrid','pages','portfolio','home','publication'].map(name=>read(`assets/js/${name}.source.js`)).join('\n');
const declarations=Object.entries(renderData).map(([name,value])=>'const '+name+'='+JSON.stringify(value)+';').join('\n');
const result=await build({stdin:{contents:declarations+'\n'+pageSource+'\n'+read('assets/js/app.source.js'),resolveDir:path.join(root,'assets/js'),sourcefile:'app.entry.js'},bundle:true,write:false,format:'esm',target:'es2020',minify:true,legalComments:'eof',define:{'process.env.NODE_ENV':'"production"'}});
const bundle=result.outputFiles[0].text;
write('assets/js/site-app.js',bundle);
const cssSources=['foundation','services','hybrid','navigation','pages','portfolio','home','studio','theme','motion','chapter-scroll','dimensional','spacing','glass'].map(name=>read('assets/css/'+name+'.css')).join('\n');
const [{css:purgedCss}]=await new PurgeCSS().purge({dynamicAttributes:['data-scrollable','data-motion','data-motion-edge','data-scene-layer','data-scene-current','data-state','data-cc-glow','data-typed'],content:[{raw:pageSource+read('assets/js/site-behaviour.js')+read('assets/js/interactive-scenes.source.js')+JSON.stringify(renderData),extension:'js'}],css:[{raw:cssSources}],safelist:{standard:[/^scene-/,/^hm-visual-/,/^studio-visual-/,/^is-/,/^motion-/,/^pf-card-/,/^dark$/]}});
// Minified stylesheet (Lighthouse "Minify CSS"); esbuild keeps rule order.
const {code:css}=await transform(purgedCss,{loader:'css',minify:true,target:['chrome111','safari16.4','firefox128']});
const sceneFiles=fs.readdirSync(path.join(root,'assets/js')).filter(file=>/^interactive-scenes-[a-f0-9]{10}\.js$/.test(file));
if(sceneFiles.length!==1)throw new Error('Build exactly one versioned 3D engine first');
const sceneFilename=sceneFiles[0];
const behaviourSource=read('assets/js/site-behaviour.js').replace("import('./interactive-scenes.js')",`import('./${sceneFilename}')`);
const behaviourVersion=createHash('sha256').update(behaviourSource).digest('hex').slice(0,10);
const behaviourFilename=`site-behaviour-${behaviourVersion}.js`;
for(const file of fs.readdirSync(path.join(root,'assets/js')))if(/^site-behaviour-[a-f0-9]{10}\.js$/.test(file)&&file!==behaviourFilename)fs.unlinkSync(path.join(root,'assets/js',file));
write('assets/js/'+behaviourFilename,behaviourSource);
const version = createHash('sha256').update(bundle + css).digest('hex').slice(0, 10);
// A new path, not only a query parameter: intermediary caches cannot serve an
// older light-theme stylesheet under the new build's CSS address.
const cssFilename=`site-${version}.css`;
for(const file of fs.readdirSync(path.join(root,'assets/css')))if(/^site-[a-f0-9]{10}\.css$/.test(file)&&file!==cssFilename)fs.unlinkSync(path.join(root,'assets/css',file));
write('assets/css/'+cssFilename,css);

const projectRoutes = Object.fromEntries(portfolioProjects.filter(project=>project.details).map(project=>[project.id,project.href]));
// One inline boot script for every page (redirects + progress/error layer);
// its hash is allowlisted in the meta CSP.
const bootInline=bootScript(`(function(){var routes=${JSON.stringify(Object.fromEntries(Object.entries(legacyRoutes).map(([from,to])=>[from,canonicalPath(to)])))},projects=${JSON.stringify(Object.fromEntries(Object.entries(projectRoutes).map(([id,to])=>[id,canonicalPath(to)])))},target=routes[location.pathname]||routes[location.pathname.endsWith('/')?location.pathname.slice(0,-1):location.pathname];if(location.pathname==='/case-study.html'){target=projects[new URLSearchParams(location.search).get('id')]||'/portfolio/';history.replaceState(null,'',target+location.hash);}else if(target){history.replaceState(null,'',target+location.search+location.hash);}})();`);
const componentFor=route=>route==='/'?'LocalHomePage':route==='/about'?'LocalAboutPage':route==='/contact'?'LocalContactPage':route==='/pricing'?'LocalPricingPage':route==='/privacy'?'LocalPrivacyPage':route==='/blog'?'LocalBlogPage':route.startsWith('/blog/')?'LocalBlogPostPage':route==='/how-we-work'?'LocalHowWeWorkPage':route.startsWith('/industries/')?'LocalIndustryPage':route==='/portfolio'?'LocalPortfolioPage':route==='/tools'?'LocalToolsPage':route==='/services'||route.startsWith('/services/')||route==='/product-design-strategy'?'LocalServicesPage':route.startsWith('/project/')?'LocalProjectPage':'LocalNotFoundPage';
function htmlFor(route,{alias=false}={}) {
  const meta={...(seo[route]||seo['/404']),...(alias?{noindex:true}:{})};
  const markup=prerender(root,route,componentFor(route),renderData);
  const brandVersion=createHash('sha256').update(read('assets/img/favicon.svg')).digest('hex').slice(0,10);
  return `<!doctype html>
<html lang="en-ZA" class="dark">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(bootInline)}" />
  <meta name="referrer" content="strict-origin-when-cross-origin" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#151f29" />
  <meta name="application-name" content="LulaZel" />
  <meta name="apple-mobile-web-app-title" content="LulaZel" />
  <meta name="color-scheme" content="dark" />
  <style>${read('assets/css/theme.css')}body{margin:0}${bootCss}</style>
  ${seoHead(publication,route,meta)}
  <link rel="icon" href="/assets/img/favicon.svg?v=${brandVersion}" type="image/svg+xml" />
  <link rel="icon" href="/assets/img/favicon.png?v=${brandVersion}" sizes="32x32" />
  <link rel="apple-touch-icon" href="/assets/img/apple-touch-icon.png?v=${brandVersion}" />
  <link rel="manifest" href="/site.webmanifest" />
  <link rel="preload" href="/assets/fonts/poppins-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin />
  <link rel="preload" href="/assets/fonts/poppins-latin-800-normal.woff2" as="font" type="font/woff2" crossorigin />
  <link rel="stylesheet" href="/assets/css/${cssFilename}" />
  <script>${bootInline}</script>
  <script type="module" src="/assets/js/site-app.js?v=${version}"></script>
  <script type="module" src="/assets/js/${behaviourFilename}"></script>
</head>
<body>
  <div id="lz-progress" aria-hidden="true"><span></span></div>
  <div id="root">${markup}</div>
  <noscript><p>JavaScript enables filtering, navigation menus and inline enquiry feedback. You can still browse the links, submit an enquiry or <a href="mailto:${site.email}">email LulaZel</a>.</p></noscript>
</body>
</html>
`;
}
const activeRoutes=Object.keys(seo).filter(route=>route!=='/404');
write('index.html',htmlFor('/'));
write('404.html',htmlFor('/404'));
for(const route of activeRoutes.filter(route=>route!=='/'))write(route.slice(1)+'/index.html',htmlFor(route));
for(const [alias,destination]of Object.entries(legacyRoutes)) {
 if(alias==='/index.html')continue;
 const file=alias.endsWith('.html')?alias:alias+'/index.html';
 write(file.slice(1),htmlFor(destination,{alias:true}));
}
write('case-study.html',htmlFor('/portfolio',{alias:true}));
// Search engines and AI answer engines (ChatGPT search, Copilot, Perplexity, Claude,
// Gemini, Apple) are explicitly welcome; only build tooling stays private.
const crawlers=['Googlebot','Bingbot','DuckDuckBot','Applebot','OAI-SearchBot','ChatGPT-User','GPTBot','PerplexityBot','Perplexity-User','ClaudeBot','Claude-SearchBot','Claude-User','Google-Extended','Applebot-Extended','CCBot','meta-externalagent'];
write('robots.txt',publication.url?`User-agent: *
Allow: /
Disallow: /reference/
Disallow: /scripts/

${crawlers.map(bot=>'User-agent: '+bot).join('\n')}
Allow: /
Disallow: /reference/
Disallow: /scripts/

# Plain-text studio summary for AI assistants: ${publication.url}/llms.txt
Sitemap: ${publication.url}/sitemap.xml
`:`User-agent: *
Disallow: /
# Set SITE_URL and rebuild when the production domain is ready.
`);
write('sitemap.xml',`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${publication.url?Object.entries(seo).filter(([,meta])=>!meta.noindex).map(([,meta])=>'  <url><loc>'+escapeHtml(publication.url+meta.canonical)+'</loc>'+(publication.lastUpdated?'<lastmod>'+publication.lastUpdated+'</lastmod>':'')+'</url>').join('\n'):''}
</urlset>
`);
/** llms.txt: a concise, factual Markdown summary that AI assistants and answer
 * engines can read in one request. Generated from the same content as the pages. */
if(publication.url){
 const o=publication.url,link=p=>o+(p==='/'?'/':p.replace(/\/$/,'')+'/'),rand=n=>'R'+String(n).replace(/\B(?=(\d{3})+(?!\d))/g,',');
 const services=[...catalogue.services,...strategyServices];
 const lines=[`# ${publication.legalName}`,'',`> ${publication.description}`,'',
  `${publication.legalName} (also written ${publication.alternateNames.filter(n=>n!==publication.legalName).join(', ')}) is a digital studio based in Johannesburg, South Africa, working with businesses nationwide and remotely. It has been designing and building since ${publication.foundingDate}; ${publication.ownerName} is its Strategist | Product Developer.`,'',
  '## Key facts','',`- Name: ${publication.legalName} (short: ${publication.name})`,`- Location: Johannesburg, Gauteng, South Africa — serves all of South Africa and remote clients`,`- Strategist | Product Developer: ${publication.ownerName}`,`- Building since: ${publication.foundingDate}`,`- Projects shipped or in progress: ${portfolioProjects.length}`,`- Website: ${o}/`,`- Email: ${publication.email}`,`- Phone / WhatsApp: ${publication.telephone}`,'',
  '## Services','',...services.map(service=>`- [${service.title}](${link(service.path||'/services/'+service.slug)}): ${service.summary}`),'',
  '## Starting prices (South African Rand)','',...site.pricing.packages.map(item=>`- ${item.label}: from ${rand(item.from)} — ${item.bestFor} ([${item.service}](${link(item.path)}))`),...site.pricing.custom.map(item=>`- ${item.label}: custom quote — ${item.summary}`),'','Prices exclude third-party costs such as hosting plans, domains, payment fees and ad spend. Every project gets a written quote before work begins.','',
  '## Main pages','',...Object.entries(seo).filter(([,meta])=>!meta.noindex&&!/^\/(project|amazon|graphic|design)\//.test(meta.canonical)).map(([,meta])=>`- [${meta.title.split(' | ')[0]}](${o+meta.canonical}): ${meta.description}`),'',
  '## Selected work','',...Object.entries(seo).filter(([,meta])=>!meta.noindex&&/^\/(project|amazon|graphic|design|brand-strategy|microfinance|website-design-conversion)/.test(meta.canonical)).map(([,meta])=>`- [${meta.title.split(' | ')[0]}](${o+meta.canonical}): ${meta.description}`),`- Full portfolio: ${o}/portfolio/`,'',
  '## Frequently asked questions','',...site.faq.flatMap(item=>[`### ${item.question}`,'',item.answer,'']),
  '## Contact','',`- Get a quote: ${o}/contact/`,`- Pricing: ${o}/pricing/`,`- WhatsApp: https://wa.me/${publication.telephone.replace(/\D/g,'')}`,`- Email: ${publication.email}`,''];
 write('llms.txt',lines.join('\n'));
 // IndexNow ownership key (Bing, Yandex, Seznam, Naver…); see .github/workflows/indexnow.yml.
 if(publication.indexNowKey)write(publication.indexNowKey+'.txt',publication.indexNowKey);
}
write('site.webmanifest',JSON.stringify({name:publication.name,short_name:'LulaZel',start_url:'/',display:'browser',background_color:'#151f29',theme_color:'#151f29',icons:[{src:'/assets/img/icon-192.png?v='+createHash('sha256').update(read('assets/img/favicon.svg')).digest('hex').slice(0,10),sizes:'192x192',type:'image/png'},{src:'/assets/img/icon-512.png?v='+createHash('sha256').update(read('assets/img/favicon.svg')).digest('hex').slice(0,10),sizes:'512x512',type:'image/png'}]},null,2)+'\n');
write('assets/js/publication.data.json',JSON.stringify({publication,routes:seo,aliases:legacyRoutes},null,2)+'\n');
console.log(`Generated ${activeRoutes.length} prerendered pages plus aliases. SEO: ${publication.url||'staging noindex (set SITE_URL for launch)'}`);
