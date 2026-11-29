import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createApp} from '../src/app.js';
import {Router} from '../src/router.js';
import {addWallpaperRoutes,linkPolicy,wizardSteps} from '../src/wallpaper-routes.js';
import {createBackend} from '../src/backend.js';
import {HttpError} from '../src/errors.js';
import {normalizeSettings} from '../../wallpaper-api/src/link-settings.js';
import {applyWizard} from '../../wallpaper-api/src/link-wizard.js';
import {createE621Service} from '../../wallpaper-api/src/e621.js';

const user={id:7,username:'Alice',set_count:400,mascot:'ki'},other={id:8,username:'Bob'};
const initial={id:12,user_id:7,never_expires:true,expires:null,friends_only:false,blacklist:'gore',theme:null,min_score:0,terms:'Hello <script>attack()</script><b>world</b>',post_url:'https://static1.e621.net/data/aa/bb/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg',post_thumbnail_url:'https://static1.e621.net/data/preview/aa/bb/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg',post_description:'Test',created_at:new Date().toISOString(),updated_at:new Date().toISOString(),wizard_page:null};
const post={id:999,file:{url:'https://static1.e621.net/data/cc/dd/cccccccccccccccccccccccccccccccc.png'},preview:{url:'https://static1.e621.net/data/preview/cc/dd/cccccccccccccccccccccccccccccccc.jpg'},sample:{url:'https://static1.e621.net/data/sample/cc/dd/cccccccccccccccccccccccccccccccc.jpg'},tags:{general:['safe'],species:['cat']},rating:'s',description:'Verified'};
const form=fields=>({method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({authenticity_token:'valid',...fields})});
async function fixture(t,{anonymous=false,quarantined=false,ban=false,unavailable=false,masterOnly=false}={}) {
  const state={link:{...initial},calls:[],comments:[],memberships:[],kinks:[],anonymous,quarantined,ban,unavailable,masterOnly};
  const cache=new Map();
  const e621Service=createE621Service({userAgent:'Walltaker-web-test',
    store:{get:async key=>cache.get(key)??null,set:async(key,value)=>cache.set(key,value),takeSlot:async()=>0,pause:async()=>{}},
    fetchImpl:async url=>{
      const request=new URL(url);assert.equal(request.searchParams.get('mode'),'extended');assert.equal(request.searchParams.has('v1'),false);
      return Response.json([{id:post.id,files:{meta:{ext:'png'},original:post.file,preview:{jpg:post.preview.url,webp:null},sample:{jpg:post.sample.url,webp:null}},tags:post.tags,rating:post.rating,description:post.description}]);
    },
  });
  const graph=()=>({links:[state.link],users:[user,other],abilities:state.masterOnly?[{id:1,link_id:12,ability:'is_master_only'}]:[],memberships:state.memberships,kinks:state.kinks,leashes:[],past_links:[],connected:[]});
  const backend=async(group,op,input)=>{
    state.calls.push({group,op,input});
    if(group==='browser') {
      if(op==='context')return {user:state.anonymous?null:{...user,quarantined:state.quarantined},graph:graph(),csrf_token:'valid',flags:{}};
      if(op==='csrf')return {verified:input.tokens.includes('valid')};
      if(op==='authorize')return {allowed:true};
      if(op==='link') {
        if(!['12','alias'].includes(input.identifier))throw new HttpError(404,'Private link');
        return {link_id:12,graph:graph()};
      }
      if(op==='hydrate')return {graph:graph()};
      if(op==='user')return {user_id:7,graph:graph()};
      if(op==='thread')return {thread_id:3,graph:graph()};
    }
    if(group==='activity')return {visit:{id:1},ban:state.ban};
    if(group==='social') {
      if(op==='comments')return {comments:state.comments};
      if(op==='comment-create'){state.comments.push({id:1,user_id:7,content:input.content});return {comment_id:1};}
      if(op==='message-send')return {thread_id:input.thread_id};
      return {count:0,notifications:[]};
    }
    if(group==='discovery')return {links:[state.link],new_user_links:[],graph:graph(),page:1,query:'test',total:1,has_next:false,link_id:12};
    if(group==='links') {
      if(op==='list')return {links:[state.link]};
      if(op==='export')return {text:'[Feed]\nfeed = 12\n'};
      if(op==='wizard-start'){state.link.wizard_page='intro';return {link:state.link};}
      if(op==='wizard-apply') {
        if(input.step!==state.link.wizard_page)throw new HttpError(409,'Step changed');
        const result=applyWizard(input.step,input.choices,state.link);
        state.link={...state.link,...normalizeSettings(result.changes,state.link,400),wizard_page:result.wizardPage};
        return {link:state.link,next_step:result.nextStep};
      }
      if(op==='create'||op==='update') {
        try {state.link={...state.link,...normalizeSettings(input.attributes,state.link,400)};}
        catch(error){const e=new HttpError(422,error.message);e.errors=error.errors;throw e;}
        return {link:state.link};
      }
      return {};
    }
    if(group==='wallpaper')return op==='history'?[{...post,post_url:post.file.url,id:1}]:{};
    if(group==='e621') {
      if(state.unavailable)throw new HttpError(503,'Unavailable');
      return e621Service[op](input);
    }
    throw Error('Unexpected '+group+'/'+op);
  };
  const router=new Router();addWallpaperRoutes(router);
  const app=createApp({baseUrl:'http://localhost',secretKeyBase:'test-native-wallpapers',backendUrl:'http://localhost'}, {router,backend,proxy:()=>{throw Error('Rails must be unreachable');},logger:{error(){}}});
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const get=(path,options={})=>fetch('http://localhost:'+server.address().port+path,{redirect:'manual',...options});
  return {...state,state,get};
}
test('all wallpaper/search pages and lazy frames render natively without Rails',async t=>{
  const {get}=await fixture(t);
  for(const path of ['/links','/links/new','/links/12','/links/alias','/links/12/edit','/browse','/search','/search/index','/search?q=test','/search/query?q=test','/search/results?q=test','/porn_search/index?link=12','/porn_search/search?link=12','/porn_search/index?message_thread=3','/porn_search/search/kinks_for/12','/links/12/comments','/links/12/comments/new','/users/Alice/history','/users/Alice/sets']) {
    const response=await get(path);assert.equal(response.status,200,path);assert.equal(response.headers.get('x-walltaker-renderer'),'node-native',path);assert.doesNotMatch(await response.text(),/<script>attack\(\)/,path);
  }
  const frame=await get('/links/12/comments',{headers:{'turbo-frame':'link_comments'}});assert.doesNotMatch(await frame.text(),/<!doctype/);
  const full=await get('/porn_search/search?link=12&full_rerender=1');assert.match(full.headers.get('content-type'),/turbo-stream/);assert.match(await full.text(),/target="pornsearch_input"/);
});
test('create/update whitelist settings and preserve submitted validation errors',async t=>{
  const {state,get}=await fixture(t);
  let response=await get('/links',form({'link[terms]':'Changed','link[user_id]':'8','link[post_url]':'https://evil.invalid','link[min_score]':'30'}));
  assert.equal(response.status,303);const call=state.calls.find(c=>c.group==='links'&&c.op==='create');assert.deepEqual(call.input.attributes,{terms:'Changed',min_score:'30'});assert.equal(call.input.actor_id,7);
  response=await get('/links/12',form({_method:'patch','link[theme]':'two tags','link[terms]':'Keep <me>'}));assert.equal(response.status,422);assert.match(await response.text(),/Keep &lt;me&gt;/);assert.equal(state.link.terms,'Changed');
  response=await get('/links/12',form({_method:'patch','link[theme]':'cat',commit:'Update and Test'}));assert.equal(response.headers.get('location'),'/links/12/edit');assert.equal(state.link.theme,'cat');
});
test('wallpaper selection uses only verified e621 files and current owner policy',async t=>{
  const {state,get}=await fixture(t,{anonymous:true});
  const response=await get('/links/alias?link%5Bpost_id%5D=999',form({_method:'patch','link[post_url]':'https://evil.invalid','link[user_id]':'8'}));
  assert.equal(response.status,303);const selected=state.calls.find(c=>c.group==='e621'&&c.op==='select');assert.deepEqual(selected.input.policy,linkPolicy({link:initial,graph:{}}));
  const update=state.calls.find(c=>c.group==='wallpaper'&&c.op==='update').input;assert.equal(update.post_url,post.file.url);assert.equal(update.link_id,12);assert.equal(update.set_by_id,null);assert.equal(update.expected_policy.user_id,7);assert.equal(update.tags,'safe cat rating:s');
  const rejected=await get('/links/12',form({_method:'patch','link[post_id]':'0'}));assert.equal(rejected.status,303);assert.equal(state.calls.filter(c=>c.group==='wallpaper').length,1);
});
test('CSRF, private links, quarantine, bans, master-only and anonymous settings remain protected',async t=>{
  const {state,get}=await fixture(t,{anonymous:true});
  const noCsrf=await get('/links/12',form({authenticity_token:'bad',_method:'patch','link[post_id]':'999'}));assert.equal(noCsrf.status,422);assert.ok(!state.calls.some(c=>c.group==='e621'));
  assert.equal((await get('/links/999')).status,404);
  assert.equal((await get('/links/12',form({_method:'patch','link[terms]':'Forbidden'}))).headers.get('location'),'/login');
  state.ban=true;assert.equal((await get('/links/12',form({_method:'patch','link[post_id]':'999'}))).status,403);
  state.ban=false;state.masterOnly=true;assert.equal((await get('/links/12',form({_method:'patch','link[post_id]':'999'}))).status,403);
  state.masterOnly=false;state.anonymous=false;state.quarantined=true;assert.equal((await get('/links/12',form({_method:'patch','link[post_id]':'999'}))).status,403);
  assert.ok(!state.calls.some(c=>c.group==='wallpaper'));
});
test('eight-step wizard persists each choice, resumes, rejects stale steps and finishes',async t=>{
  const {state,get}=await fixture(t);
  const head=await get('/links/wizard',{method:'HEAD'});assert.equal(head.status,302);assert.equal(state.link.wizard_page,null);
  const foreign=await get('/links/wizard',{headers:{'sec-fetch-site':'cross-site'}});assert.equal(foreign.status,403);
  const start=await get('/links/wizard');assert.equal(start.headers.get('location'),'/links/12/wizard/intro');
  for(const step of wizardSteps) {
    const show=await get('/links/12/wizard/'+step);assert.equal(show.status,200,step);assert.match(await show.text(),/wizard\.[a-f0-9]+\.css/);
    if(step==='orgasmic_conclusion')break;
    const choices={intro:{gooner:'false'},summon:{impatient:'false'},control:{protect:'3'},kinks:{terms:'Wizard terms'},gender:{'blacklisted_parts[]':'cloaca'},surprise:{theme:''},no_fun:{friends_only:'true'}}[step];
    const apply=await get('/links/12/wizard/'+step+'/apply',form(choices));assert.equal(apply.status,303,step);assert.equal(apply.headers.get('location'),'/links/12/wizard/'+wizardSteps[wizardSteps.indexOf(step)+1]);
  }
  assert.equal(state.link.wizard_page,null);assert.equal(state.link.friends_only,true);assert.match(state.link.blacklist,/cloaca/);
  const stale=await get('/links/12/wizard/intro/apply',form({gooner:'false'}));assert.equal(stale.headers.get('location'),'/links/12/wizard/orgasmic_conclusion');
});
test('e621 outages preserve retry forms, and update-and-test saves before reporting outage',async t=>{
  const {state,get}=await fixture(t,{unavailable:true});
  const response=await get('/porn_search/search?link=12&tags=cat',{headers:{'turbo-frame':'pornsearch_results'}});assert.equal(response.status,503);assert.match(await response.text(),/temporarily unavailable/);
  for(const target of ['link=12','message_thread=3']) {
    const failed=await get('/porn_search/search?'+target+'&tags=cat&full_rerender=1',{headers:{'turbo-frame':'pornsearch_results',accept:'text/vnd.turbo-stream.html'}});
    assert.equal(failed.status,503);assert.match(failed.headers.get('content-type'),/turbo-stream/);
    const body=await failed.text();assert.match(body,/target="pornsearch_input"/);assert.match(body,/id="tags"[^>]*value="cat"/);assert.match(body,/target="pornsearch_results"/);assert.match(body,/temporarily unavailable/);
  }
  const updated=await get('/links/12',form({_method:'patch','link[terms]':'Saved despite outage',commit:'Update and Test'}));assert.equal(updated.status,303);assert.equal(state.link.terms,'Saved despite outage');
});
test('comments, reactions, abilities, export and embed formats use their own Node services',async t=>{
  const {state,get}=await fixture(t);
  for(const fields of [{_method:'patch','link[response_type]':'horny','link[response_text]':'Great!'}])assert.equal((await get('/links/12',form(fields))).status,303);
  assert.equal((await get('/links/12/comments',form({'comment[content]':'Hello'}))).status,303);
  assert.equal((await get('/links/12/abilities/can_show_videos',form({}))).status,303);
  for(const type of ['form','short','link','wallpaper','default']){
    const response=await get('/links/12/embed?type='+type+'&fit=contain&background=ff0000');assert.equal(response.status,200,type);assert.equal(response.headers.get('x-frame-options'),null);assert.equal(response.headers.get('content-security-policy'),'frame-ancestors *');assert.doesNotMatch(await response.text(),/<header>/);
  }
  const exported=await get('/links/12/walltaker.toml');assert.match(exported.headers.get('content-type'),/application\/toml/);assert.match(await exported.text(),/feed = 12/);
  const result=await get('/links/12.json');assert.equal((await result.json()).user_id,7);
  assert.ok(state.calls.some(c=>c.op==='reaction'));assert.ok(state.calls.some(c=>c.op==='comment-create'));
  state.link.response_type=2;state.link.response_text='Hated';assert.doesNotMatch(await (await get('/links/12')).text(),/class="link--response"/);
  state.link.response_type=1;assert.match(await (await get('/links/12')).text(),/💦 said while cumming/);
});
test('backend transports wallpaper history arrays and nullable e621 results with signed credentials',async()=>{
  const calls=[];
  const call=createBackend({secretKeyBase:'test',baseUrl:'http://backend',fetchImpl:async(url,options)=>{calls.push({url:String(url),options});return new Response(JSON.stringify(String(url).includes('wallpaper-history')?[]:null),{headers:{'content-type':'application/json'}});}});
  assert.deepEqual(await call('wallpaper','history',{user_id:7,kind:'sent',limit:50}),[]);assert.equal(calls[0].options.method,'GET');assert.match(calls[0].url,/user_id=7/);assert.equal(calls[0].options.body,undefined);
  assert.equal(await call('e621','select',{post_id:1}),null);assert.match(calls[1].options.headers.authorization,/^Bearer [a-f0-9]{64}$/);
});

test('e621 browser pages carry the link owner’s kinks through the full view model',async t=>{
  const {state,get}=await fixture(t);
  state.memberships=[{id:1,user_id:'7',kink_id:'21',is_starred:true},{id:2,user_id:8,kink_id:22}];
  state.kinks=[{id:21,name:'owner_kink',works_on_e621:true},{id:22,name:'other_users_kink',works_on_e621:true}];
  for(const path of ['/porn_search/index?link=12','/porn_search/search/kinks_for/12']) {
    const response=await get(path,{headers:{'turbo-frame':path.includes('kinks_for')?'kink_tools':'pornsearch'}});assert.equal(response.status,200);const body=await response.text();assert.match(body,/id="kink_21" class="kink valid"/);assert.match(body,/owner_kink/);assert.doesNotMatch(body,/other_users_kink/);
    const href=/<a href="([^"]+)" target="_self" data-turbo-frame="pornsearch_results" data-turbo-stream>owner_kink/.exec(body)?.[1];assert.ok(href,'Kink must be a Turbo-interceptable stream link');
    const selected=await get(href.replaceAll('&amp;','&'),{headers:{'turbo-frame':'pornsearch_results',accept:'text/vnd.turbo-stream.html'}});assert.equal(selected.status,200);assert.match(selected.headers.get('content-type'),/turbo-stream/);
    const stream=await selected.text();assert.match(stream,/target="pornsearch_input"/);assert.match(stream,/id="tags"[^>]*value="owner_kink"/);assert.match(stream,/target="pornsearch_results"/);
  }
  assert.ok(state.calls.some(c=>c.group==='e621'&&c.op==='search'&&c.input.tags==='owner_kink'));
});

// Optional real-Turbo regression: WALLTAKER_TEST_BROWSER=/path/to/chromium
test('embedded typed and kink searches render results, outages and retries in Turbo', {skip:!process.env.WALLTAKER_TEST_BROWSER}, async t=>{
  const {chromium}=await import('playwright-core');
  const {state,get}=await fixture(t,{anonymous:true});
  state.memberships=[{id:1,user_id:7,kink_id:21}];
  state.kinks=[{id:21,name:'owner_kink',works_on_e621:true}];
  const base=new URL((await get('/links/12')).url).origin;
  const browser=await chromium.launch({executablePath:process.env.WALLTAKER_TEST_BROWSER,headless:true,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page=await browser.newPage(),errors=[];
  page.setDefaultTimeout(10000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>localStorage.setItem('age','true'));
  await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  await page.goto(base+'/links/alias');
  const search=async(tags,status)=>{
    await page.locator('#tags').fill(tags);
    const response=page.waitForResponse(r=>r.url().includes('/porn_search/search?') && new URL(r.url()).searchParams.get('tags')===tags);
    await page.getByRole('button',{name:'Search E621'}).click();
    assert.equal((await response).status(),status);
  };
  await search('cat',200);
  await page.locator('#pornsearch_results img').waitFor();
  await page.locator('#pornsearch_results a', {hasText:'next'}).click();
  await page.waitForFunction(()=>document.querySelector('.pornsearch_results__buttons span')?.textContent==='2');
  await page.locator('#kink_21 a').click();
  await page.waitForFunction(()=>document.querySelector('#tags')?.value==='owner_kink');
  assert.equal(await page.locator('.pornsearch_results__buttons span').innerText(),'1');

  state.unavailable=true;
  await search('retry_cat',503);
  await page.locator('#pornsearch_results [role="alert"]').waitFor();
  assert.equal(await page.locator('#tags').inputValue(),'retry_cat');
  await page.locator('#kink_21 a').click();
  await page.waitForFunction(()=>document.querySelector('#tags')?.value==='owner_kink');
  assert.match(await page.locator('#pornsearch_results').innerText(),/temporarily unavailable/);
  state.unavailable=false;
  await search('cat',200);
  await page.locator('#pornsearch_results img').waitFor();
  assert.doesNotMatch(await page.locator('#pornsearch').innerText(),/Content missing/);
  assert.deepEqual(errors,[]);
  assert.equal(new URL(page.url()).pathname,'/links/alias');
});

test('wallpaper expansion loads the original, restores the thumbnail and follows live updates', {skip:!process.env.WALLTAKER_TEST_BROWSER},async t=>{
  const {chromium}=await import('playwright-core');
  const {createBroadcastRenderer}=await import('../src/broadcasts.js');
  const {state,get}=await fixture(t,{anonymous:true});
  const base=new URL((await get('/links/12')).url).origin;
  const browser=await chromium.launch({executablePath:process.env.WALLTAKER_TEST_BROWSER,headless:true,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page=await browser.newPage(),requests=new Set(),errors=[];
  let failOriginal=false;
  page.setDefaultTimeout(10000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>localStorage.setItem('age','true'));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.pathname==='/e621-media' || url.hostname==='static1.e621.net'){
      requests.add(url.href);
      if(failOriginal && url.pathname==='/e621-media')return route.fulfill({status:502,body:'Unavailable'});
      return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>'});
    }
    return url.origin===base?route.continue():route.abort();
  });
  await page.goto(base+'/links/12');
  const figure=page.locator('#link_details_12 figure'),image=figure.locator('img'),toggle=figure.locator('button');
  const thumbnail=await figure.getAttribute('data-embiggen-toggle-thumbnail-value');
  const original=await figure.getAttribute('data-embiggen-toggle-original-value');
  assert.equal(await image.getAttribute('src'),thumbnail);
  assert.ok(!requests.has(new URL(original,base).href),'Collapsed pages must not fetch the original');
  const expectSource=source=>page.waitForFunction(value=>document.querySelector('#link_details_12 figure img')?.getAttribute('src')===value,source);
  await toggle.click();await expectSource(original);
  assert.match(await figure.getAttribute('class'),/embiggened/);
  await toggle.click();await expectSource(thumbnail);
  await toggle.click();await expectSource(original);
  await page.reload();await expectSource(original);

  state.link.post_url='https://static1.e621.net/data/cc/dd/cccccccccccccccccccccccccccccccc.png';
  state.link.post_thumbnail_url='https://static1.e621.net/data/sample/cc/dd/cccccccccccccccccccccccccccccccc.jpg';
  const render=createBroadcastRenderer({secretKeyBase:'test-native-wallpapers',baseUrl:base});
  const updated=await render({template:'links/details',locals:{link:12},graph:{links:[state.link],users:[user]}});
  await page.evaluate(content=>{
    const stream=document.createElement('turbo-stream');stream.setAttribute('action','replace');stream.setAttribute('target','link_details_12');
    const template=document.createElement('template');template.innerHTML=content;stream.append(template);document.body.append(stream);
  },updated);
  await page.waitForFunction(previous=>{
    const figure=document.querySelector('#link_details_12 figure');
    return figure?.dataset.embiggenToggleOriginalValue!==previous && figure?.classList.contains('embiggened') && figure.querySelector('img').getAttribute('src')===figure.dataset.embiggenToggleOriginalValue;
  },original);
  const nextThumbnail=await figure.getAttribute('data-embiggen-toggle-thumbnail-value');
  await toggle.click();await expectSource(nextThumbnail);
  failOriginal=true;
  await figure.evaluate(element=>{element.dataset.embiggenToggleOriginalValue='/e621-media?token=unavailable-test-image';});
  await toggle.click();
  await page.waitForFunction(()=>{
    const figure=document.querySelector('#link_details_12 figure'),image=figure?.querySelector('img');
    return figure?.classList.contains('embiggened') && image?.getAttribute('src')===figure.dataset.embiggenToggleThumbnailValue && image.complete && image.naturalWidth>0;
  });
  assert.deepEqual(errors,[]);
});
