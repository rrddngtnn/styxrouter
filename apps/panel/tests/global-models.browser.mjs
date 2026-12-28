import { selectChoice } from './panel-select.browser.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin=process.env.PANEL_TEST_URL || 'http://127.0.0.1:5198';
if(!['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname)) throw Error('Local fixture only');
const rows=[{id:'alpha/base',owned_by:'alpha',type:'chat',root:'base',context_length:8192,capabilities:{vision:true}},{id:'alpha/base-high',owned_by:'alpha',root:'base-high',parent:'base',type:'chat',capabilities:{tool_calling:true}},{id:'alpha/orphan-low',owned_by:'alpha',type:'embedding'},{id:'custom/vendor/foo',owned_by:'custom',root:'wrong/root',type:'chat',capabilities:{vision:true}}];
rows[0].name='Nova 5 (Alpha)';
rows[0].capabilities.effort_tiers=['none','low','high'];
for (const width of [320,1440]) test(`global models ${width}: grouping, filters, identity and keyboard`,async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 try {const page=await browser.newPage({viewport:{width,height:900},reducedMotion:'reduce'}),requests=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',async route=>{const req=route.request(),u=new URL(req.url());if(u.pathname.startsWith('/api/')||u.pathname.startsWith('/v1/')){requests.push(u);if(u.pathname==='/api/model-metadata' && req.method()==='PATCH'){const body=req.postDataJSON();requests.push(body);return route.fulfill({status:200,json:{model:{...body,contextWindow:body.contextWindow,supportsThinking:false,supportsVision:false,supportsTools:false,overrides:{contextWindow:body.contextWindow,supportsThinking:body.supportsThinking,supportsVision:body.supportsVision,supportsTools:body.supportsTools}}}});}const fixtures={'/v1/models':{data:rows},'/api/providers':{providers:[{id:'alpha',name:'Alpha'}]},'/api/provider-nodes':{nodes:[{id:'node-id',name:'My node',prefix:'custom'}]},'/api/model-metadata':{model:{provider:u.searchParams.get('provider'),modelId:u.searchParams.get('modelId'),contextWindow:8192,supportsThinking:false,supportsVision:false,supportsTools:false,overrides:{contextWindow:null,supportsThinking:null,supportsVision:null,supportsTools:null}}}};return route.fulfill({status:fixtures[u.pathname]?200:501,json:fixtures[u.pathname]||{error:'unexpected'}});}if(u.origin!==new URL(origin).origin||req.method()!=='GET')return route.abort();return route.continue();});
 await page.goto(`${origin}/panel/tests/global-models.fixture.html`);await page.getByText('orphan-low',{exact:false}).first().waitFor();
 await page.screenshot({path:`${process.env.TMPDIR}/global-models-${width}.png`,fullPage:true});
 assert.ok(await page.getByText('My node (custom)',{exact:false}).count());
 assert.equal(await page.getByRole('button',{name:'Alpha (2)'}).count(),1);
 assert.equal(await page.getByText('alpha/orphan-low',{exact:true}).count(),1);
 await page.getByLabel('Search models').fill('Nova');
 const base=page.getByRole('row').filter({hasText:'Nova 5'});
 await base.getByText('alpha/base',{exact:true}).waitFor();
 assert.equal(await base.getByText('low – high',{exact:true}).count(),1);
 await page.getByLabel('Search models').fill('');
 const family=page.getByRole('button',{name:/base.*2 models/i});assert.equal(await family.count(),1);await family.focus();await page.keyboard.press('Enter');await page.getByText('alpha/base-high',{exact:true}).waitFor();
 await selectChoice(page.getByLabel('Filter by type'),'chat');await selectChoice(page.getByLabel('Filter by capability'),'Vision');assert.equal(await page.getByText('2 models',{exact:false}).count()>0,true);assert.equal(await page.getByText('alpha/base-high',{exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'Alpha (1)'}).count(),1);assert.equal(await page.getByRole('button',{name:'My node (custom) (1)'}).count(),1);
 await selectChoice(page.getByLabel('Filter by provider'),'custom');await page.getByRole('button',{name:'Configure'}).click();await page.getByRole('dialog').getByLabel('Context window (tokens)').waitFor();const lookup=requests.filter(u=>u.pathname==='/api/model-metadata').at(-1);assert.equal(lookup.searchParams.get('provider'),'node-id');assert.equal(lookup.searchParams.get('modelId'),'vendor/foo');
 await page.keyboard.press('Escape');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0);
 if(width===320){const region=page.getByRole('region',{name:'Models table'});assert.equal(await region.getAttribute('tabindex'),'0');if(await region.evaluate(e=>e.scrollWidth>e.clientWidth)){await region.focus();await page.keyboard.press('ArrowRight');await page.waitForTimeout(200);assert.ok(await region.evaluate(e=>e.scrollLeft)>0);}}
 await page.getByRole('button',{name:'Inspect custom model ID'}).click();await page.getByLabel('Provider',{exact:true}).fill('manual-provider');await page.getByLabel('Model ID',{exact:true}).fill('vendor/manual');await page.getByRole('button',{name:'Inspect model',exact:true}).click();await page.getByRole('dialog').getByLabel('Context window (tokens)').waitFor();const manual=requests.filter(u=>u.pathname==='/api/model-metadata').at(-1);assert.equal(manual.searchParams.get('provider'),'manual-provider');assert.equal(manual.searchParams.get('modelId'),'vendor/manual');await page.getByLabel('Context window (tokens)').fill('123456');await page.getByRole('dialog').getByRole('button',{name:'Save',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'});const saved=requests.find(x=>x.modelId==='vendor/manual');assert.equal(saved.provider,'manual-provider');assert.equal(saved.contextWindow,123456);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
