/** Dependency-free rendering/data checks. Run after build-site.mjs. */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..');
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
const json=name=>JSON.parse(read(name));
const data={window:{}};
data.window.SITE=JSON.parse(read('assets/js/site.content.json'));
data.window.TOOLS_DATA=JSON.parse(read('assets/js/tools.content.json'));
const catalogue=json('assets/js/services.catalogue.json');
const strategies=json('assets/js/strategy.services.json');
const categories=json('assets/js/portfolio.categories.json');
const projects=json('assets/js/portfolio.projects.json');
const nodes=tree=>Array.isArray(tree)?tree.flatMap(nodes):tree&&typeof tree==='object'?[tree,...nodes(tree.children)]:[];
const text=tree=>Array.isArray(tree)?tree.map(text).join(' '):tree===null||tree===undefined?'':typeof tree==='object'?text(tree.children):String(tree);
function render(component,url='/'){
  const parsed=new URL(url,'https://example.test');
  const navigation=[];
  const context={
    g:{createElement:(type,props,...children)=>typeof type==='function'?type({...props,children}):({type,props:props||{},children}),Fragment:'fragment',useState:value=>[value,()=>{}],useEffect:()=>{},useRef:value=>({current:value})},
    Qt:()=>({pathname:parsed.pathname,search:parsed.search}),va:()=>value=>navigation.push(value),XA:'metadata',ve:'link',Bn:'header',zn:'footer',URLSearchParams,
    localServiceCatalogue:catalogue,localStrategyServices:strategies,localPortfolioCategories:categories,localPortfolioProjects:projects,localSiteContent:data.window.SITE,localToolsContent:data.window.TOOLS_DATA,localHomeContent:json('assets/js/home.content.json'),localHomeArtworkVersion:'test'
  };
  const tree=vm.runInNewContext(read('assets/js/services.source.js')+'\n'+read('assets/js/hybrid.source.js')+'\n'+read('assets/js/pages.source.js')+'\n'+read('assets/js/portfolio.source.js')+'\n'+read('assets/js/home.source.js')+'\n'+component+'();',context);
  return {tree,navigation,elements:nodes(tree)};
}
for(const service of strategies){
  const {elements,tree}=render('LocalServicesPage',service.path);
  assert.equal(elements.filter(node=>node.type==='h1').length,1);
  assert.equal(elements.filter(node=>node.props.className==='svc-feature').length,6);
  assert.equal(elements.filter(node=>node.props.className==='pf-card').length,0);
  // Project links appear only inside the Selected work chapter (real portfolio items).
  const workIds=new Set(nodes(elements.find(node=>node.props.id==='service-work')||{children:[]}).filter(node=>node.props).map(node=>node));
  assert.equal(elements.filter(node=>/\/(project|graphic|amazon)\//.test(node.props.to||'')&&!workIds.has(node)).length,0,'Project links only in Selected work');
  assert.ok(text(tree).includes(service.title));
  const artworkSources=elements.filter(node=>node.type==='img').map(node=>node.props.src.split('?')[0]);
  assert.equal(new Set(artworkSources).size,artworkSources.length,'No repeated chapter artwork on '+service.title);
  console.log('✓ Shared service layout; projects only in Selected work: '+service.title);
}
assert.deepEqual(categories.map(item=>item.label),['All projects','Website','Product Design','Apps','Built Tools','AI Prompt']);
for(const category of categories){
  const {elements,navigation}=render('LocalPortfolioPage','/portfolio?filter='+category.id);
  const count=category.id==='all'?categories.filter(item=>item.id!=='all').reduce((sum,item)=>sum+projects.filter(project=>project.categories.includes(item.id)).length,0):projects.filter(project=>project.categories.includes(category.id)).length;
  assert.equal(elements.filter(node=>node.props.className==='pf-card').length,count);
  assert.equal(elements.filter(node=>node.type==='select').length,0);
  const tabs=elements.find(node=>node.props.className==='pf-category-jumps');
  assert.equal(nodes(tabs).filter(node=>node.type==='link').length,6);
  assert.ok(nodes(tabs).some(node=>node.props['aria-current']==='page'));
  if(!count)assert.ok(elements.some(node=>node.props.className==='pf-empty'));
  console.log('✓ Portfolio filter '+category.label+': '+count+' projects');
}
// Owner-requested correction: design and development have equal weight.
const homeContent=json('assets/js/home.content.json');
for(const copy of [homeContent.about.description,data.window.SITE.about.intro,data.window.SITE.about.paragraphs[0]]) {
 assert.match(copy,/design/i);assert.match(copy,/develop|code/i);
}
assert.ok(!JSON.stringify(data.window.SITE).includes('Gojo'));
assert.ok(!JSON.stringify(data.window.SITE).includes('millions of screens'));
assert.doesNotMatch(data.window.SITE.about.paragraphs.join(' '),/iOCO|Vodacom|Toyota|CV|employment|Figma|React|Angular/);
assert.match(data.window.SITE.about.paragraphs.join(' '),/design.*develop/i);
assert.deepEqual(projects.filter(p=>p.categories.includes('apps')).slice(0,4).map(p=>p.id),['lulafind','onescreen-business','ai-lifeos','lawmania']);
for(const component of ['LocalAboutPage','LocalContactPage']) {
 const view=render(component),social=view.elements.find(node=>node.props.className==='page-socials');
 assert.ok(social,'Social icons appear on '+component);
 assert.deepEqual(nodes(social).filter(node=>node.type==='a'||node.type==='button').map(node=>text(node).trim()),component==='LocalAboutPage'?['LinkedIn','Facebook','Instagram','Wanna see the Gurus?','×']:['LinkedIn','Facebook','Instagram']);
 assert.equal(nodes(social).filter(node=>node.type==='a').length,1,'Only the confirmed LinkedIn URL is active');
 assert.equal(nodes(social).filter(node=>node.type==='button'&&node.props.disabled).length,2,'Unknown social profiles must not become guessed links');
}

const footerView=render('LocalSiteFooter');
for(const href of ['tel:+27837195064','mailto:'+data.window.SITE.email,'https://calendly.com/lulamile_m/meet-lulamile?month=2026-11']) assert.ok(footerView.elements.some(node=>node.props.href===href));
assert.equal(footerView.elements.filter(node=>node.props.className==='footer-contact-icon').length,4);
assert.ok(!footerView.elements.some(node=>String(node.props.href||'').includes('linkedin.com')),'LinkedIn belongs on About/Contact, not footer CTA');
const footerNav=footerView.elements.find(node=>node.type==='nav'&&node.props['aria-label']==='Footer');
assert.deepEqual(nodes(footerNav).filter(node=>node.type==='link'||node.type==='a').map(node=>text(node)),['Services','Work','Pricing','How I work','About']);
assert.ok(footerView.elements.some(node=>node.type==='h2'&&text(node)==='Let’s make it  work.'));
assert.ok(!footerView.elements.some(node=>node.props.to==='/contact'),'No duplicate footer Let’s Talk button');
assert.deepEqual(footerView.elements.filter(node=>node.props.className==='footer-icon-label').map(node=>text(node).replace(/\s/g,'')),['Call','Email','Meeting','Enquiry']);
const enquiryForm=footerView.elements.find(node=>node.type==='form');
assert.equal(enquiryForm.props.action,'https://formspree.io/f/xvkgqalq');
assert.equal(enquiryForm.props.method,'POST');
assert.ok(footerView.elements.some(node=>node.type==='dialog'&&node.props['aria-labelledby']==='enquiry-title'));
assert.ok(footerView.elements.some(node=>node.props['aria-haspopup']==='dialog'));
assert.ok(!/Our Services|Explore|Let’s Connect/.test(text(footerView.tree)));
assert.ok(footerView.elements.some(node=>node.props.href==='tel:+27837195064'));
assert.ok(!footerView.elements.some(node=>node.props.id==='footer-call-options'));
const backToTop=render('LocalBackToTop');
assert.ok(backToTop.elements.some(node=>node.type==='button'&&node.props['aria-label']==='Back to top'));
assert.ok(backToTop.elements.some(node=>node.type==='button'&&node.props.hidden===true&&node.props.tabIndex===-1),'Back to top starts hidden and outside tab order');
assert.ok(read('assets/js/app.source.js').includes('h(LocalBackToTop)'));
assert.ok(!read('assets/js/site-app.js').includes('Open ambient music player'));
console.log('✓ Footer: three navigation links, four labelled contacts, enquiry dialog and floating Back to top');
const homeView=render('LocalHomePage');
assert.equal(homeView.elements.filter(node=>node.type==='h1').length,1);
assert.equal(homeView.elements.filter(node=>node.type==='main').length,1);
assert.equal(homeView.elements.filter(node=>(node.props.className||'').split(' ').includes('hm-panel')).length,12);
assert.deepEqual(homeView.elements.filter(node=>node.props.className==='pf-card').map(node=>node.props['data-project']),['ai-lifeos','nerdma','prodops','prompt-delivery-app','foodiezone']);
for(const card of homeView.elements.filter(node=>node.props.className==='pf-card')){
 const children=nodes(card),title=children.findIndex(node=>node.props.className==='pf-compact-name'),action=children.findIndex(node=>(node.props.className||'').split(' ').some(name=>['pf-action-bar','pf-copy-prompt','pf-release-badge','pf-apk-download'].includes(name)));
 assert.ok(title>=0&&action>title,'Names/details precede project actions, including Home features');
}

assert.equal(homeView.elements.filter(node=>node.type==='footer').length,1);
assert.ok(homeView.elements.some(node=>node.props.href==='#hosting'));
assert.ok(homeView.elements.some(node=>node.type==='img'&&node.props.src==='/assets/img/lulamile.webp'));
assert.ok(!/Google reviews|Our Services|Let’s Connect|5\+ years|30\+ projects/i.test(text(homeView.tree)));
for(const service of [...catalogue.services.map(item=>({path:'/services/'+item.slug})),...strategies]) assert.ok(homeView.elements.some(node=>node.props.to===service.path),'Home links to '+service.path);
assert.ok(read('assets/js/app.source.js').includes("path:'/',element:h(LocalHomePage)"));
assert.match(read('assets/css/navigation.css'),/\.rhino-mobile-menu\s*\{[^}]*position:absolute; top:100%/,'Mobile menu must overlay, never resize the header and Home stage');
assert.equal(homeView.elements.filter(node=>node.props.className==='hm-process-card').length,3);
assert.equal(homeView.elements.filter(node=>node.props.className==='hm-testimonial-card').length,data.window.SITE.testimonials.length);
// The numbered section rail is a DOM-driven component rendered in LocalPageFrame
// (present on every page); it scans main for section[id] at mount. Verify the
// home page still owns its real sections and the rail component is wired in.
assert.ok(read('assets/js/pages.source.js').includes('h(LocalSectionRail)'),'Section rail is rendered in every page frame');
assert.ok(read('assets/js/hybrid.source.js').includes('function LocalSectionRail'),'Section rail component exists');
const homeSections=homeView.elements.filter(node=>node.type==='section'&&node.props.id);
assert.ok(homeSections.length>=7,'Home page has real numbered sections for the rail');
assert.ok(read('assets/js/hybrid.source.js').includes("'aria-label':'Page scroll progress'"),'Section rail exposes a scroll progress bar');
assert.ok(homeView.elements.some(node=>node.props['aria-roledescription']==='carousel'));
assert.ok(!homeView.elements.some(node=>node.props.className==='hm-testimonial-card'&&/Google|★|verified/i.test(text(node))),'Do not invent third-party ratings or verification');

for(const step of data.window.SITE.process) {assert.ok(text(homeView.tree).includes(step.title));assert.ok(text(homeView.tree).includes(step.body));}
assert.deepEqual(homeView.elements.filter(node=>node.type==='blockquote').map(node=>text(node)),Array.from(data.window.SITE.testimonials,person=>person.message));
assert.equal(homeView.elements.filter(node=>node.props.className==='hm-personal-mark').length,0,'No repeated owner-name stamp in Home chapters');
for(const component of ['LocalContactPage','LocalPortfolioPage','LocalToolsPage','LocalPrivacyPage']){
 const view=render(component);assert.ok((text(view.elements.find(node=>node.type==='main')).match(/Lulamile/gi)||[]).length<=2,'No repeated personal-name labels on '+component);
}
for(const service of [...catalogue.services.map(item=>({path:'/services/'+item.slug})),...strategies])assert.ok(!/Lulamile/i.test(text(render('LocalServicesPage',service.path).tree)),'Services use brand rather than repeated owner names');
assert.ok(text(footerView.tree).includes('LulaZel Digital Studio'),'Footer names the studio');assert.ok(text(render('LocalAboutPage').tree).includes('Strategist | Product Developer')&&!/\bfounder\b/i.test(text(render('LocalAboutPage').tree)),'About credits Lulamile as Strategist | Product Developer');
{const aboutView=render('LocalAboutPage'),aboutText=text(aboutView.tree).replace(/\s+/g,' ');
 assert.ok(aboutText.includes('About / Lulamile'),'About is a personal page');
 assert.ok(aboutText.includes('I call my Gurus')&&aboutText.includes('on standby and get things done in the wink of an eye'),'About explains the Gurus');
 assert.ok(!aboutText.includes('What I do')&&!/Led by/.test(aboutText),'About drops What I do and Led by lines');
 for(const work of ['Department of Public Service and Administration','DecisionGrid','Design System & Components','Discipline Management System','PILIR Management System','CABS Memo','Strategic Planning System','Provision of Norms and Standards'])assert.ok(aboutText.includes(work),'Who I’ve built for lists '+work);
 assert.ok(aboutText.includes('Wanna see the Gurus?'),'About has the Gurus button');
 assert.ok(!aboutView.elements.some(node=>node.props.id==='about-team'||/team-card|team-marquee/.test(node.props.className||'')),'About no longer has a Team section');
 assert.ok(aboutText.includes('Timeline & Process')&&aboutText.includes('No static mockups. You see a working frontend from week 1 – our engineers finish the backend.'),'About has the Timeline & Process section');
 for(const label of ['UI/UX & Product Design','Website Design & Development','Brand Identity','Your contacts','+ design & engineering team','Project time'])assert.ok(aboutText.includes(label),'Timeline shows '+label);
 for(const step of ['Research','Concepts','Identity system','Brand in action','Guidelines','Support','Your identity lives in code: a working brand page, animated logo and key screens.'])assert.ok(aboutText.includes(step),'Brand Identity timeline shows '+step);
 assert.equal(aboutView.elements.filter(node=>node.props.role==='tab').length,3,'Timeline has three service tabs');
 assert.ok(aboutText.includes('Who I’ve built for.'),'About lists who I’ve built for');
 for(const name of ['Ronald Modiba','Keitumetse Donald Bokaba','Siphelele Ntuli'])assert.ok(aboutText.includes(name),'Gurus popup names '+name);}
assert.equal(homeContent.about.action,'About LulaZel');
assert.ok(homeContent.about.lines.includes('LulaZel.'));
assert.ok(/\bI (design|build|do)\b/.test(JSON.stringify(data.window.SITE.about))&&!/\b(we|our|us)\b/i.test(JSON.stringify(data.window.SITE.about)),'About copy speaks in first person');
assert.ok(render('LocalPrivacyPage').elements.some(node=>node.type==='article'&&node.props.className.includes('privacy-article')),'Privacy has a dedicated inner-padding surface');
const art=homeView.elements.filter(node=>node.props.className==='hm-vector-art');
assert.equal(art.length,7);
assert.equal(new Set(art.map(node=>node.props.src)).size,7);
for(const node of art) {const svg=read(node.props.src.slice(1).split('?')[0]);assert.ok(svg.includes('<svg'));assert.ok(!svg.includes('<image'));}
assert.equal(strategies.length,1);
assert.equal(strategies[0].title,'Product Design & Strategy');
const redirects=Object.fromEntries(Object.entries(json('assets/js/legacy.routes.json')).filter(([route])=>['/website-design-conversion','/brand-strategy-and-amazon-growth','/microfinance-impact-consulting'].includes(route)));
for(const [old,target] of Object.entries(redirects)) {
 assert.ok(!homeView.elements.some(node=>node.props.to===old));
 assert.ok(read(old.slice(1)+'/index.html').includes(JSON.stringify(old)+':'+JSON.stringify(target+'/')),'Legacy redirects land on the canonical trailing-slash address');
}
console.log('✓ Home: seven original SVG scenes, balanced design/development copy, process and source-attributed testimonials');
const portfolioView=render('LocalPortfolioPage','/portfolio');
assert.ok(portfolioView.elements.some(node=>node.props.href==='#portfolio-projects'));
assert.ok(portfolioView.elements.some(node=>node.props.className==='pf-hero-overline'));
assert.equal(portfolioView.elements.filter(node=>node.props.className==='pf-open-icon').length,0);
assert.ok(portfolioView.elements.filter(node=>node.type==='svg').every(node=>node.props['aria-hidden']===true));
assert.equal(projects.length,32);assert.deepEqual(projects.filter(p=>p.categories.includes('built-tools')).map(p=>p.id),['forma','lularelay','prodops','designops']);{const dpsa=projects.find(p=>p.id==='dpsa');assert.equal(dpsa.type,'nda');assert.ok(!dpsa.href&&!dpsa.details,'NDA work never links');const card=portfolioView.elements.find(node=>node.props['data-project']==='dpsa');assert.ok(card,'DPSA card on Work');assert.equal(nodes(card).filter(node=>node.type==='a'||node.props.to).length,0,'DPSA card is not clickable');assert.ok(text(card).includes('NDA protected'));}
for(const project of projects.filter(p=>p.imageRemote)){assert.match(project.image,/\.webp$/,'A real preview ships with '+project.id);const card=portfolioView.elements.find(node=>node.props['data-project']===project.id);assert.ok(nodes(card).some(node=>node.type==='img'&&node.props.src===project.image),'Bundled preview shows before any remote cover: '+project.id);}
assert.ok(!/work.in.progress/i.test(JSON.stringify(projects.find(p=>p.id==='forma'))),'Forma is published');
assert.deepEqual(projects.find(project=>project.id==='lulagazette').categories,['website']);
{const prodops=projects.find(item=>item.id==='prodops'),card=homeView.elements.find(node=>node.props['data-project']==='prodops');assert.ok(nodes(card).some(node=>node.type==='a'&&node.props.href===prodops.categoryActions.home.href&&node.props.target==='_blank'&&node.props['aria-label']==='Open demo — ProdOps'),'Home ProdOps card opens the live demo');assert.ok(nodes(card).some(node=>(node.props.className||'').includes('pf-card-tag')),'Home ProdOps card carries the Demo tag');assert.ok(!projects.find(item=>item.id==='lulagazette').featured);}
for(const id of ['nerdma','foodiezone']){
 const project=projects.find(item=>item.id===id),card=homeView.elements.find(node=>node.props['data-project']===id);
 assert.ok(nodes(card).some(node=>node.type==='a'&&node.props.href===project.siteUrl&&node.props.target==='_blank'&&node.props['aria-label']==='Visit website — '+project.client));
}
const delivery=projects.find(project=>project.id==='prompt-delivery-app');
assert.equal(projects.find(project=>project.id==='lulagazette').projectLabel,'In-house web project');
assert.equal(delivery.projectLabel,undefined);assert.equal(delivery.homeProjectLabel,'AI prompt');
assert.equal(projects.find(project=>project.id==='ai-lifeos').homeCardDescription,'');
for(const [id,label] of [['designops','In-house project'],['addmoredigital','Work project'],['snb','Open Sesyme work project'],['nerdma','Client project (ESG & web design)'],['heritagebites','Client project']])assert.equal(projects.find(project=>project.id===id).status,label);
const designPrompt=projects.find(project=>project.id==='prompt-halfman-design-app-home-screen-flow');
assert.equal(designPrompt.client,'Design App Home screen flow');assert.equal(designPrompt.title,designPrompt.client);assert.equal(designPrompt.href,'https://selar.com/m/le-loux');
assert.equal(delivery.client,'Delivery App');assert.ok(delivery.details.prompt.includes('Track your parcel'));
assert.ok(delivery.details.prompt.includes('Johannesburg to Durban'));assert.equal(delivery.image,'/assets/img/portfolio/prompt-delivery-app.webp');

assert.ok(!text(portfolioView.tree).includes('Archive'));
assert.ok(!JSON.stringify(projects).includes('shubhamranjan'));
const lulafind=projects.find(project=>project.id==='lulafind');
assert.equal(lulafind.apkUrl,'https://drive.google.com/file/d/1aMZrI_pVEF5nQMmvbquNJGIeG2kXNFWT/view?usp=sharing');
assert.equal(lulafind.status,'Android APK');
const lunia=projects.find(project=>project.id==='lunianetwork');
assert.equal(lunia.status,undefined,'No separate Google Play availability label');
assert.match(lunia.cardDescription,/2019.*2024.*no longer being updated/);
assert.match(lunia.details.sections[1].paragraphs.join(' '),/2024 because it was no longer being updated/);
const oneScreen=projects.find(project=>project.id==='onescreen-business');
assert.equal(oneScreen.androidReleaseUrl,'https://github.com/LulamileMkhungela/One-Screen-Business/releases/tag/v2.1.0-apk');
assert.equal(oneScreen.status,undefined);
{const sesyme=projects.find(project=>project.id==='sesyme'),snb=projects.find(project=>project.id==='snb');assert.deepEqual(sesyme.categories,['product-design']);assert.equal(sesyme.type,'case-study');assert.equal(sesyme.year,'2019');assert.match(sesyme.details.sections.at(-1).paragraphs.join(' '),/decommissioned.*closed down/);assert.equal(snb.type,'external');assert.equal(snb.href,'https://www.snbconsultancy.co.za/');assert.ok(!snb.details,'SnB is a live redirect; its overview sits in the Sesyme case study');assert.equal(json('assets/js/legacy.routes.json')['/project/snb'],'/project/sesyme');}
assert.equal(oneScreen.type,'external');assert.ok(!oneScreen.apkUrl,'Do not invent an uninspected APK asset name');
for(const id of ['lunianetwork']){const project=projects.find(item=>item.id===id);assert.equal(project.year,'2019');assert.equal(project.historical,true);assert.ok(project.cardDescription.length>40);}

assert.ok(!JSON.stringify(lulafind).includes('Pending Google Play'));assert.ok(!JSON.stringify(lulafind).includes('main.zip'));
for(const project of projects.filter(project=>project.categories.includes('apps'))){
 assert.ok(project.cardDescription?.length>40,'Every app has a short visible description');
 assert.deepEqual(project.storeLinks,{appStore:null,googlePlay:null});
 const card=portfolioView.elements.find(node=>node.props['data-project']===project.id),descendants=nodes(card);
 assert.equal(descendants.filter(node=>node.type==='button'&&node.props.disabled===true&&node.props.className==='pf-store-control').length,project.historical?0:2);
 if(project.id==='lulafind')assert.ok(descendants.some(node=>node.type==='a'&&node.props.href===project.apkUrl&&node.props['aria-label']==='Download APK — LulaFind'));
}

const prompts=projects.filter(project=>project.categories.includes('ai-prompt'));
assert.deepEqual(prompts.map(project=>project.promptTier),[...Array(5).fill('premium'),...Array(6).fill('free')]);
assert.deepEqual(prompts.filter(project=>project.promptTier==='free').map(project=>project.client),['Service Provider App','Finance homescreen','Delivery App','Food delivery app home screen','OtO e-commerce website','Fashion shopping app home screen']);
for(const project of prompts) {
 if(project.promptTier==='premium') {assert.equal(project.type,'external');assert.equal(project.href,'https://selar.com/m/le-loux');assert.ok(!project.details?.prompt);}
 else {assert.ok(project.details.prompt.length>100);assert.equal(read(project.details.promptDownload.slice(1)).trim(),project.details.prompt);}
}
for(const id of ['lawmania','ai-lifeos']) {
 const project=projects.find(item=>item.id===id);assert.equal(project.type,'coming-soon');assert.ok(project.description.length>100);assert.ok(!project.href);assert.ok(!project.sourcePending);
}
assert.ok(projects.find(item=>item.id==='heritagebites').description.includes('testing link'));
assert.ok(!projects.find(item=>item.id==='wethinkcode-gbv').image.endsWith('hackathon.jpg'));
assert.ok(render('LocalAboutPage').elements.some(node=>node.props.href==='https://www.linkedin.com/in/lulamile-mkhungela/'));

for(const category of ['website','product-design','apps','built-tools']) {
 const result=render('LocalPortfolioPage','/portfolio?filter='+category);
 for(const project of projects.filter(project=>project.categories.includes(category))) {
  const card=result.elements.find(node=>node.props['data-project']===project.id);
  const descendants=nodes(card);
  if(project.type==='coming-soon')assert.equal(descendants.filter(node=>node.type==='a'||node.type==='link').length,0);
  else if(project.siteUrl||project.categoryActions?.[category]?.type==='external'||project.type==='external')assert.ok(descendants.some(node=>node.type==='a'&&node.props.target==='_blank'&&node.props.rel==='noopener noreferrer'));
 }
}
const websiteFood=render('LocalPortfolioPage','/portfolio?filter=website').elements.find(node=>node.props['data-project']==='foodiezone');
assert.ok(nodes(websiteFood).some(node=>node.props.href==='https://loux91.github.io/foodiezone/'));
const productFood=render('LocalPortfolioPage','/portfolio?filter=product-design').elements.find(node=>node.props['data-project']==='foodiezone');
assert.ok(nodes(productFood).some(node=>node.props.href==='https://loux91.github.io/foodiezone/'&&text(node).includes('Visit website')));
for(const project of projects.filter(item=>item.details)) {
 const result=render('LocalProjectPage',project.href);
 assert.equal(result.elements.filter(node=>node.type==='h1').length,1);
 assert.ok(text(result.tree).includes(project.client));
 assert.ok(read(project.href.slice(1)+'/index.html').includes('/assets/js/site-app.js'));
}
console.log('✓ Owner portfolio: correct category actions, no linked coming-soon cards, fourteen local project pages');
for(const weight of [400,500,600,700,800]) assert.ok(fs.existsSync(path.join(root,`assets/fonts/poppins-latin-${weight}-normal.woff2`)));
const nav=render('LocalSiteHeader','/portfolio');
const primary=nav.elements.find(node=>node.props.className==='rhino-primary');
assert.deepEqual(nodes(primary).filter(node=>node.type==='link').map(node=>text(node)),['Home','Services','Work','Pricing','About']);
assert.ok(nav.elements.some(node=>(node.props.className||'').includes('rhino-contact')&&text(node).includes('Let’s talk')));
const headerContact=nav.elements.find(node=>(node.props.className||'').includes('rhino-contact'));
assert.equal(headerContact.props.href,'https://wa.me/27837195064');
assert.equal(headerContact.props.target,'_blank');
assert.ok(text(headerContact).includes('Have an idea?'));
assert.ok(text(headerContact).includes('On WhatsApp'));
assert.equal(nav.elements.filter(node=>node.props.className==='hybrid-service-nav').length,1);
const serviceNav=nav.elements.find(node=>node.props.className==='hybrid-service-nav');
assert.equal(nodes(serviceNav).filter(node=>node.type==='link').length,catalogue.services.length+1);
assert.ok(!text(serviceNav).includes('All services'));
for(const component of ['LocalAboutPage','LocalContactPage','LocalToolsPage']){
  const result=render(component);
  assert.equal(result.elements.filter(node=>node.type==='h1').length,1);
  assert.equal(result.elements.filter(node=>node.type==='main').length,1);
  console.log('✓ Shared app page: '+component);
}
const html=read('index.html');
for(const name of ['work.html','services.html','about.html','contact.html','tools.html','case-study.html','404.html'])assert.ok(read(name).includes('/assets/js/site-app.js?v='),'One runtime for '+name);
assert.ok(!html.includes('assets/js/shell.js'));
assert.ok(html.includes('"/work.html":"/portfolio/"'));
assert.ok(read('portfolio/index.html').includes('/assets/js/site-app.js?v='));
console.log('✓ Exact main navigation, legacy URL compatibility and one shared runtime');

assert.ok(!read("assets/js/site-app.js").includes("l.jsx(hA,{})"),"No upstream Analytics mount");
assert.ok(!read("assets/js/site-app.js").includes("l.jsx(SA,{})"),"No upstream Speed Insights mount");
assert.ok(!read("assets/js/app.source.js").includes("setTimeout"),"No delayed route remount curtains");

for(const id of ["lawmania","ai-lifeos"]){
 const project=projects.find(item=>item.id===id);assert.deepEqual(project.platforms,["Web","Mobile"]);assert.equal(project.status,"Coming soon");assert.equal(project.href,null);
}
assert.equal(projects.find(item=>item.id==="lawmania").image,"/assets/img/portfolio/lawmania-feed.webp");
assert.equal(projects.find(item=>item.id==="onescreen-business").image,"/assets/img/portfolio/onescreen-business-home.webp");

assert.equal(projects.find(item=>item.id==="ai-lifeos").image,"/assets/img/portfolio/ai-lifeos-dashboard.webp");

const grouped=render('LocalPortfolioPage','/portfolio');
assert.equal(grouped.elements.filter(node=>node.props.className==='pf-category-section').length,5);
for(const section of grouped.elements.filter(node=>node.props.className==='pf-category-section')){
 const category=section.props.id.replace('portfolio-category-','');assert.equal(nodes(section).filter(node=>node.props.className==='pf-card').length,projects.filter(project=>project.categories.includes(category)).length);
 assert.ok(nodes(section).some(node=>node.type==='button'&&node.props['aria-expanded']===true));
}
assert.equal(grouped.elements.filter(node=>node.props.className==='pf-card-description').length,0);

// Studio brand: pricing page uses the owner-approved calculator starting prices.
const pricing=data.window.SITE.pricing;
assert.deepEqual(pricing.packages.map(item=>[item.id,item.from]),[['website',8500],['ecommerce',15000],['app',25000],['system',35000],['brand',1500]],'Starting prices must stay the owner-approved calculator bases');
const serviceTitles=catalogue.services.concat(strategies).map(item=>item.title);
for(const item of [...pricing.packages,...pricing.custom]){assert.ok(serviceTitles.includes(item.service),'Quote preselects a real service: '+item.service);assert.ok(serviceTitles.includes(item.service));}
const pricingView=render('LocalPricingPage','/pricing');
assert.equal(pricingView.elements.filter(node=>node.type==='h1').length,1);
const pricingCards=pricingView.elements.filter(node=>node.props.className==='pricing-card');
assert.equal(pricingCards.length,5);assert.equal(pricingView.elements.filter(node=>node.props.className==='pricing-card pricing-card-open').length,1,'Open-ended custom card completes the grid');
for(const price of ['R8,500','R15,000','R25,000','R35,000','R1,500'])assert.ok(text(pricingView.tree).includes(price),'Pricing shows '+price);
for(const card of pricingCards)assert.ok(nodes(card).some(node=>node.type==='a'&&node.props.href==='/contact/#contact-intro'&&node.props['aria-controls']==='footer-enquiry'),'Every package has a quote link that works without JavaScript');
assert.equal(pricingView.elements.filter(node=>node.props.className==='pricing-custom-row').length,json('assets/js/site.content.json').pricing.custom.length);
assert.ok(pricingView.elements.some(node=>node.props.id==='calculator'),'Instant estimate lives on Pricing');
assert.ok(read('pricing/index.html').includes('R8,500'),'Pricing is prerendered');
assert.ok(read('sitemap.xml').includes('/pricing/'),'Pricing is in the sitemap');
// Trust strip: every figure is computed from site data; no invented "N+" style claims.
const trust=homeView.elements.find(node=>node.props.className==='hm-trust');
assert.ok(trust,'Home shows the studio trust strip');
assert.ok(text(trust).includes(String(projects.length)),'Trust strip counts the published projects');assert.ok(text(trust).replace(/\s+/g,'').includes(catalogue.services.length+'Services'),'Trust strip counts the published services');
assert.doesNotMatch(text(trust),/\d\+/);
assert.ok(homeView.elements.some(node=>node.props.to==='/pricing'),'Home links to Pricing');
// Personal voice: the site speaks as Lulamile ("I"). Testimonials, client-voice
// questions and AI prompts are quoted and exempt; "we agreed"/"we should talk" are inclusive.
const siteCopy={...data.window.SITE};delete siteCopy.testimonials;
const ownCopy=JSON.stringify(siteCopy,(key,value)=>['question','q','prompt','message'].includes(key)?undefined:value)+JSON.stringify(homeContent);
assert.doesNotMatch(ownCopy.replace(/we agreed|we should talk|most of us| – our engineers finish the backend\./g,''),/\b(We|we|our|Our|we’re|we’ve|we’ll|ourselves)\b/,'Site copy speaks as I, not we');
assert.doesNotMatch(ownCopy,/senior (tech )?team|team of four|one team/i,'No studio-team framing left');
console.log('✓ Studio brand: Pricing page with approved starting prices, quote links, calculator and verifiable trust facts');
