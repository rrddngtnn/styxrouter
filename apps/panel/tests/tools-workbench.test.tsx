import {test, expect} from 'bun:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import {Tools, SnippetCard, buildTunnelSnippets, ALL_TOOLS, buildSnippets} from '../src/pages/Tools';

test('every existing client produces a configuration with correctly normalized endpoints',()=>{
 for(const client of ALL_TOOLS) {
  const recipes=buildSnippets(client.id,'https://router.example/v1','YOUR_STYX_KEY','provider/model');
  expect(recipes.length).toBeGreaterThan(0);
  for(const recipe of recipes)expect(recipe.body).not.toContain('/v1/v1');
 }
});

test('secret-bearing snippet payload is never rendered',()=>{
 const html=renderToStaticMarkup(<SnippetCard title="Example" file="bash / zsh" body="YOUR_STYX_KEY" secretBody="synthetic-secret-sentinel"/>);
 expect(html).not.toContain('synthetic-secret-sentinel');
 expect(html).toContain('Copy with key');
});

test('all cURL examples authenticate through the same router key gate',()=>{
 const recipes=buildSnippets('curl','https://router.example/gateway/v1','fixture-key','provider/model');
 for(const {body} of recipes){
  expect(body).toContain('Authorization: Bearer fixture-key');
  expect(body).not.toContain('x-api-key:');
 }
 expect(recipes.find(({body})=>body.includes('/v1/messages'))?.body).toContain('anthropic-version: 2023-06-01');
});

test('direct links select one configuration and never turn query text into credentials or commands',()=>{
 const previous=Object.getOwnPropertyDescriptor(globalThis,'location');
 Object.defineProperty(globalThis,'location',{configurable:true,value:{origin:'http://127.0.0.1:5198',hostname:'localhost'}});
 try {
  const render=(params:string)=>renderToStaticMarkup(<MemoryRouter initialEntries={['/tools?'+params]}><Tools/></MemoryRouter>);
  const html=render('client=unknown&example=999&key=synthetic-secret-sentinel&model=wrong-model&base=wrong-host');
  for(const label of ['Clients','Network','API reference','Client tools: Claude Code','Router base URL','Test connection','YOUR_STYX_KEY']) expect(html).toContain(label);
  for(const probe of ['synthetic-secret-sentinel','wrong-model','wrong-host','Copy with key</button>']) expect(html).not.toContain(probe);
  for (const client of ALL_TOOLS) {
   const view=render(`client=${client.id}`);
   expect(view).toContain(`Client tools: ${client.name}`);
   expect(view.match(/<pre\b/g)).toHaveLength(1);
  }
  expect(render('client=codex-desktop&example=1')).toContain('STYX_API_KEY=YOUR_STYX_KEY');
  expect(render('client=codex-desktop&example=2')).toContain('model_catalog_url');
  const cli=render('client=antigravity-cli&example=1');
  expect(cli).toContain('agy --no-server');
  expect(cli).toContain('AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai');
  expect(cli).not.toMatch(/Download launcher|Managed JSON|Antigravity model picker|--model|admin_settings/);
  for(const mode of ['tunnels','endpoints']) {
   const other=render(`tab=${mode}`);
   expect(other).not.toContain('type="password"');
   expect(other).not.toContain('Test connection');
  }
  expect(render('tab=endpoints')).toContain('/v1/codex/models');
 } finally {
  if(previous)Object.defineProperty(globalThis,'location',previous);else Reflect.deleteProperty(globalThis,'location');
 }
});

test('Codex Desktop and CLI share a parseable provider, with separate app and shell credentials',()=>{
 const url='https://router.example/gateway/v1/';
 const id='vendor/Org/CaseSensitive-"Model"';
 const key='synthetic-secret-sentinel';
 const [app,env]=buildSnippets('codex-desktop',url,key,id);
 const [terminal,launch]=buildSnippets('codex',url,key,id);
 expect(app!.file).toBe('~/.codex/config.toml');
 expect(app!.body).toBe(terminal!.body);
 expect(app!.body).not.toContain(key);
 expect(Bun.TOML.parse(app!.body)).toMatchObject({model:id,model_provider:'styx',model_providers:{styx:{
  wire_api:'responses',env_key:'STYX_API_KEY',base_url:'https://router.example/gateway/v1',
  model_catalog_url:'https://router.example/gateway/v1/codex/models',
 }}});
 expect(env!.file).toBe('~/.codex/.env');
 expect(env!.body).toBe(`STYX_API_KEY=${key}`);
 expect(launch!.body).toEndWith('\ncodex');
 for (const unsafe of ['key\nOTHER=bad', 'key#truncated', 'key$EXPANSION']) {
  expect(buildSnippets('codex-desktop',url,unsafe,id)[1]!.body).toBe('STYX_API_KEY=YOUR_STYX_KEY');
 }
});

test('SSH explicit ports match command and config without executable interpolation',()=>{
 const snippets=buildTunnelSnippets('ssh','30200','styx.example.com','alice@host.example',{sshPort:'2222',remotePort:'20128'});
 expect(snippets[0]!.body).toContain('-p 2222');
 expect(snippets[0]!.body).toContain('-L 127.0.0.1:30200:127.0.0.1:20128');
 expect(snippets[1]!.body).toContain('  Port 2222');
 expect(snippets[1]!.body).toContain('LocalForward 127.0.0.1:30200 127.0.0.1:20128');
 for(const bad of ['0','22;id','65536']) expect(()=>buildTunnelSnippets('ssh','30200','styx.example.com','alice@host',{sshPort:bad,remotePort:'20128'})).toThrow();
});
