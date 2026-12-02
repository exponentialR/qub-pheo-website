import test from 'node:test';import assert from 'node:assert/strict';import {database} from './support/database.mjs';
import {accessApi,AGREEMENT} from '../server/http.js';import {base64url} from '../server/auth.js';
const origin='https://portal.example',sam='sam-admin@university.example',sean='sean-admin@university.example';let keys,pem,jwk;
test.before(async()=>{keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);jwk={...await crypto.subtle.exportKey('jwk',keys.publicKey),kid:'test',alg:'RS256'};pem='-----BEGIN PRIVATE KEY-----\n'+Buffer.from(await crypto.subtle.exportKey('pkcs8',keys.privateKey)).toString('base64')+'\n-----END PRIVATE KEY-----';});
async function token(email){const e=new TextEncoder(),h=base64url(e.encode(JSON.stringify({alg:'RS256',kid:'test'}))),p=base64url(e.encode(JSON.stringify({iss:'https://test.cloudflareaccess.com',aud:['review-app'],email,exp:Date.now()/1000+1000})));return h+'.'+p+'.'+base64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,e.encode(h+'.'+p)));}
function fixture(){const {db,sqlite}=database(),permissions=[];const env={ACCESS_DB:db,ACCESS_ISSUER:'https://test.cloudflareaccess.com',ACCESS_AUDIENCE:'review-app',APPROVER_EMAILS:sam+','+sean,RELEASE_ID:'consented-v1',SCOPE_CONFIRMED:'true',GOOGLE_CLIENT_EMAIL:'fixture@example.iam.gserviceaccount.com',GOOGLE_PRIVATE_KEY:pem,DRIVE_FOLDER_ID:'approved-folder',PUBLIC_ORIGIN:origin,REQUESTS_ENABLED:'true',DELIVERY_ENABLED:'true',TURNSTILE_SECRET_KEY:'fixture-only',TURNSTILE_SITE_KEY:'fixture-only',INTAKE_RATE_SECRET:'fixture-only-random-secret'};
 const fetcher=async(url,options={})=>{if(url.endsWith('/cdn-cgi/access/certs'))return Response.json({keys:[jwk]});if(url.includes('/siteverify'))return Response.json({success:true,hostname:'portal.example',action:'eula-request'});if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'fixture'});if(url.includes('/permissions?')){if(options.method==='POST'){const p={id:'permission-1',...JSON.parse(options.body)};permissions.push(p);return Response.json(p);}return Response.json({permissions});}if(url.startsWith('https://www.googleapis.com/drive/v3/files/approved-folder?'))return Response.json({id:'approved-folder',mimeType:'application/vnd.google-apps.folder',capabilities:{canShare:true},trashed:false});throw Error('Unexpected external URL');};return {db,sqlite,env,fetcher,permissions};}
function submission({key=crypto.randomUUID(),email='researcher@university.example',file='%PDF-1.4\n'+'.'.repeat(200),version=AGREEMENT.version}={}){const f=new FormData();for(const [k,v]of Object.entries({name:'Fixture Researcher',email,institution:'Fixture University',purpose:'Academic research into collaborative assembly',agreement_version:version,acknowledged:'yes','cf-turnstile-response':'fixture-only'}))f.set(k,v);f.set('signed_eula',new File([file],'fixture-signed-eula.pdf',{type:'application/pdf'}));return new Request(origin+'/api/access/requests',{method:'POST',headers:{Origin:origin,'Idempotency-Key':key,'CF-Connecting-IP':'192.0.2.1'},body:f});}
async function review(f,path,actor=sam,body){return accessApi(new Request(origin+'/api/review/'+path,{method:body?'POST':'GET',headers:{'Cf-Access-Jwt-Assertion':await token(actor),Origin:origin,'content-type':'application/json'},body:body?JSON.stringify(body):undefined}),f.env,f.fetcher);}
test('unconfigured intake stays closed and stores no request',async()=>{const f=fixture();delete f.env.GOOGLE_PRIVATE_KEY;const r=await accessApi(submission(),f.env,f.fetcher);assert.equal(r.status,503);assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM access_requests').get().n,0);});
test('submission, private receipt and idempotent replay create no Drive permission',async()=>{const f=fixture(),key=crypto.randomUUID();const r=await accessApi(submission({key}),f.env,f.fetcher);assert.equal(r.status,201);const a=await r.json();assert.equal(a.status,'pending');assert.equal(f.permissions.length,0);const replay=await (await accessApi(submission({key}),f.env,f.fetcher)).json();assert.equal(replay.id,a.id);assert.equal(replay.receipt_token,a.receipt_token);assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM access_requests').get().n,1);const status=await accessApi(new Request(origin+'/api/access/status/'+a.id,{headers:{Authorization:'Bearer '+a.receipt_token}}),f.env,f.fetcher);const value=await status.json();assert.equal(value.status,'pending');assert(!('recipient_email' in value));assert.equal((await accessApi(new Request(origin+'/api/access/status/'+a.id,{headers:{Authorization:'Bearer wrong'}}),f.env,f.fetcher)).status,404);});
test('consumer email, wrong agreement and non-PDF input are rejected',async()=>{const f=fixture();for(const change of [{email:'person@gmail.com'},{version:'old-version'},{file:'invalid data'.repeat(40)}])assert.equal((await accessApi(submission(change),f.env,f.fetcher)).status,400);assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM access_requests').get().n,0);});
test('rate limits cap stored PDF requests',async()=>{const f=fixture();for(let i=0;i<5;i++)assert.equal((await accessApi(submission(),f.env,f.fetcher)).status,201);assert.equal((await accessApi(submission(),f.env,f.fetcher)).status,429);assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM access_requests').get().n,5);});
test('both named administrators can review, approve and deliver with separate attribution',async()=>{for(const actor of [sam,sean]){const f=fixture(),receipt=await (await accessApi(submission(),f.env,f.fetcher)).json();const list=await (await review(f,'requests',actor)).json();assert.equal(list.actor,actor);const approved=await review(f,'requests/'+receipt.id+'/decision',actor,{decision:'approve',signatureChecked:true,identityChecked:true,note:'Fixture decision reason'});assert.equal(approved.status,200);const value=await approved.json();assert.equal(value.request.status,'delivered');assert.equal(value.request.reviewer_email,actor);assert.equal(f.permissions.length,1);const audit=f.sqlite.prepare('SELECT * FROM access_events ORDER BY id').all();assert.equal(audit[0].actor_kind,'applicant_claimed');assert(audit.some(e=>e.event==='approved'&&e.actor===actor&&JSON.parse(e.details_json).note==='Fixture decision reason'));assert(audit.some(e=>e.event==='drive_reader_granted'&&e.actor===actor));}});
test('unsigned identity headers and non-admin signed identities cannot read PII',async()=>{const f=fixture();assert.equal((await review(f,'requests','intruder@example.org')).status,401);assert.equal((await accessApi(new Request(origin+'/api/review/requests',{headers:{'Cf-Access-Authenticated-User-Email':sam}}),f.env,f.fetcher)).status,401);});
test('audit is append-only, documents are private and immutable',async()=>{const f=fixture(),receipt=await (await accessApi(submission(),f.env,f.fetcher)).json();assert.throws(()=>f.sqlite.exec("UPDATE access_events SET event='forged'"));assert.throws(()=>f.sqlite.exec('DELETE FROM access_events'));assert.throws(()=>f.sqlite.prepare('UPDATE access_requests SET recipient_email=? WHERE id=?').run('other@example.org',receipt.id));const evidence=await review(f,'requests/'+receipt.id+'/evidence');assert.equal(evidence.headers.get('content-type'),'application/octet-stream');assert.equal(evidence.headers.get('cache-control'),'no-store');assert((await evidence.text()).startsWith('%PDF-'));const audit=await (await review(f,'audit')).json();assert(audit.events.some(e=>e.event==='signed_eula_downloaded'));});
test('fresh unsigned PDF snapshot hash is pinned',()=>{assert.equal(AGREEMENT.sha256,'e4d1a70fe8a6ddd60433505173ccce082b7b9917395410108a86bc88ed3ae957');});
test('agreement content change with same version blocks approval',async()=>{const f=fixture(),receipt=await (await accessApi(submission(),f.env,f.fetcher)).json();f.sqlite.exec('DROP TRIGGER request_identity_immutable');f.sqlite.prepare('UPDATE access_requests SET agreement_sha256=? WHERE id=?').run('different-document',receipt.id);const response=await review(f,'requests/'+receipt.id+'/decision',sam,{decision:'approve',signatureChecked:true,identityChecked:true});assert.equal(response.status,400);assert.equal(f.permissions.length,0);});
test('audit export paginates a fixed snapshot without dropping older history',async()=>{const f=fixture();const statement=f.sqlite.prepare("INSERT INTO access_events(event,actor,details_json,created_at) VALUES('fixture','system','{}',?)");for(let i=0;i<1100;i++)statement.run(new Date().toISOString());let after=0,through,events=[];for(;;){const query=new URLSearchParams({after:String(after)});if(through!==undefined)query.set('through',through);const response=await review(f,'audit?'+query);assert.equal(response.status,200);const data=await response.json();through=data.through;events.push(...data.events);if(data.next_cursor===null)break;after=data.next_cursor;}assert.equal(events.length,1100);assert.equal(new Set(events.map(e=>e.id)).size,1100);assert.equal(through,1100);assert(f.sqlite.prepare('SELECT count(*) AS n FROM access_events').get().n>1100);});
test('denied requests cannot be retried into a Drive grant',async()=>{const f=fixture(),receipt=await (await accessApi(submission(),f.env,f.fetcher)).json();const result=await review(f,'requests/'+receipt.id+'/decision',sean,{decision:'deny',note:'Fixture denial'});assert.equal(result.status,200);assert.equal(f.permissions.length,0);const retry=await review(f,'requests/'+receipt.id+'/retry',sam,{});assert.equal(retry.status,409);assert.equal(f.permissions.length,0);});
test('only a delivered private receipt receives its actual granted Drive link',async()=>{const f=fixture(),receipt=await (await accessApi(submission(),f.env,f.fetcher)).json();const status=()=>accessApi(new Request(origin+'/api/access/status/'+receipt.id,{headers:{Authorization:'Bearer '+receipt.receipt_token}}),f.env,f.fetcher);assert(!('access_url' in await (await status()).json()));await review(f,'requests/'+receipt.id+'/decision',sam,{decision:'approve',signatureChecked:true,identityChecked:true});const delivered=await (await status()).json();assert.equal(delivered.access_url,'https://drive.google.com/drive/folders/approved-folder');assert(!('granted_folder_id' in delivered));});

test('live connection check is private, read-only and audited while delivery is paused',async()=>{
 const f=fixture();f.env.DELIVERY_ENABLED='false';f.env.REQUESTS_ENABLED='false';
 const response=await review(f,'connection-check',sam,{});assert.equal(response.status,200);
 const result=await response.json();assert.equal(result.drive.canShare,true);assert.equal(result.drive.restricted,true);assert.equal(result.drive.permissionsChanged,false);assert.equal(result.configuration.delivery,false);assert.equal(f.permissions.length,0);
 const event=f.sqlite.prepare("SELECT * FROM access_events WHERE event='drive_connection_checked'").get();assert.equal(event.actor,sam);
 assert.equal((await review(f,'connection-check','intruder@example.org',{})).status,401);
});
test('failed connection check exposes a safe code and changes no Drive permissions',async()=>{
 const f=fixture(),previous=f.fetcher;f.fetcher=async(url,options)=>url==='https://oauth2.googleapis.com/token'?new Response('{}',{status:401}):previous(url,options);
 const response=await review(f,'connection-check',sam,{});assert.equal(response.status,502);assert.match((await response.json()).error,/GOOGLE_AUTH_401/);assert.equal(f.permissions.length,0);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM access_events WHERE event='drive_connection_failed'").get().n,1);
});
function historicalSubmission({name='Historical Researcher',email='',documentDate='2025-04-12',pdf='%PDF-1.4\n'+'.'.repeat(200),confirmed=true}={}){
 const form=new FormData();for(const [k,v]of Object.entries({name,email,institution:'',document_date:documentDate,approved_by:'Former Approver',approval_date:'',shared_by:'Former Data Custodian',sharing_date:'',source_reference:'Owner reports previous approval and delivery; original dates unknown.',notes:'Original PDF preserved',historical_confirmed:confirmed?'yes':''}))form.set(k,v);
 form.set('signed_eula',new File([pdf],'original historical form.pdf',{type:'application/pdf'}));return form;
}
async function importHistorical(f,form,actor=sam,originHeader=origin){return accessApi(new Request(origin+'/api/review/historical',{method:'POST',headers:{'Cf-Access-Jwt-Assertion':await token(actor),Origin:originHeader},body:form}),f.env,f.fetcher);}
test('historical archive preserves missing fields, original bytes and distinct importer attribution without Google calls',async()=>{
 const f=fixture(),previous=f.fetcher;f.fetcher=async(url,options)=>{assert(url.endsWith('/cdn-cgi/access/certs'),'historical import must never call Google or Turnstile');return previous(url,options);};
 f.env.DELIVERY_ENABLED='false';const response=await importHistorical(f,historicalSubmission());assert.equal(response.status,201);const {record,permissionsChanged}=await response.json();assert.equal(permissionsChanged,false);assert.equal(record.recipient_email,null);assert.equal(record.institution,null);assert.equal(record.approval_date,null);assert.equal(record.sharing_date,null);assert.equal(record.document_date,'2025-04-12');assert.equal(record.imported_by,sam);assert.equal(record.approved_by,'Former Approver');assert.equal(record.shared_by,'Former Data Custodian');assert(!('signature_bytes' in record));assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM access_requests').get().n,0);
 const list=await (await review(f,'historical',sean)).json();assert.equal(list.records[0].id,record.id);
 const detail=await (await review(f,'historical/'+record.id)).json();assert.equal(detail.record.original_filename,'original historical form.pdf');assert(detail.events.some(e=>e.event==='historical_record_imported'&&e.actor===sam&&JSON.parse(e.details_json).permissionsChanged===false));assert(!detail.events.some(e=>['approved','drive_reader_granted'].includes(e.event)));
 const evidence=await review(f,'historical/'+record.id+'/evidence');assert.equal(evidence.status,200);assert.equal(await evidence.text(),'%PDF-1.4\n'+'.'.repeat(200));assert.match(evidence.headers.get('cache-control'),/no-store/);assert.equal(f.permissions.length,0);
});
test('historical imports are idempotent, immutable and cannot silently replace attribution',async()=>{
 const f=fixture();const first=await (await importHistorical(f,historicalSubmission())).json();const second=await (await importHistorical(f,historicalSubmission())).json();assert.equal(first.record.id,second.record.id);assert.equal(second.replayed,true);assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM historical_records').get().n,1);
 assert.equal((await importHistorical(f,historicalSubmission({name:'Different Person'}))).status,409);assert.equal(f.sqlite.prepare('SELECT applicant_name FROM historical_records').get().applicant_name,'Historical Researcher');
 assert.throws(()=>f.sqlite.exec("UPDATE historical_records SET approved_by='New Approver'"));assert.throws(()=>f.sqlite.exec('DELETE FROM historical_records'));assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM access_events WHERE event='historical_record_imported'").get().n,1);
});
test('historical archive requires administrator auth, same origin, valid evidence/date and confirmation',async()=>{
 const f=fixture();assert.equal((await importHistorical(f,historicalSubmission(),'intruder@example.org')).status,401);assert.equal((await importHistorical(f,historicalSubmission(),sam,'https://untrusted.example')).status,403);
 for(const options of [{confirmed:false},{documentDate:'2025-02-30'},{email:'invalid'},{pdf:'not a PDF'.repeat(30)}])assert.equal((await importHistorical(f,historicalSubmission(options))).status,400);
 assert.equal((await accessApi(new Request(origin+'/api/review/historical'),f.env,f.fetcher)).status,401);assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM historical_records').get().n,0);
});
test('historical records have no approval, delivery or retry route',async()=>{
 const f=fixture();const {record}=await (await importHistorical(f,historicalSubmission())).json();for(const action of ['decision','retry','deliver'])assert.equal((await review(f,'historical/'+record.id+'/'+action,sam,{decision:'approve',signatureChecked:true,identityChecked:true})).status,404);assert.equal(f.permissions.length,0);
});
test('concurrent historical imports converge on one document and audit event',async()=>{
 const f=fixture();const responses=await Promise.all([importHistorical(f,historicalSubmission()),importHistorical(f,historicalSubmission())]);assert.deepEqual(responses.map(r=>r.status).sort(),[200,201]);const values=await Promise.all(responses.map(r=>r.json()));assert.equal(values[0].record.id,values[1].record.id);assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM access_events WHERE event='historical_record_imported'").get().n,1);
});
test('historical PDFs share the public intake storage cap',async()=>{
 const f=fixture();const {record}=await (await importHistorical(f,historicalSubmission())).json();f.sqlite.exec("INSERT INTO access_requests(id,recipient_email,applicant_name,institution,intended_use,release_id,agreement_version,signature_reference,created_at) SELECT 'seed','seed@university.example','Seed','University','Research','v1','v1','seed','2025-01-01'");f.sqlite.exec("WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<248) INSERT INTO access_requests(id,recipient_email,applicant_name,institution,intended_use,release_id,agreement_version,signature_reference,created_at) SELECT 'seed-'||x,'seed@university.example','Seed','University','Research','v1','v1','seed','2025-01-01' FROM n");
 assert.equal((await accessApi(submission(),f.env,f.fetcher)).status,429);assert.equal((await importHistorical(f,historicalSubmission({pdf:'%PDF-1.4\n'+'different'.repeat(40)}))).status,429);assert.equal((await (await importHistorical(f,historicalSubmission())).json()).record.id,record.id);
});
test('historical contacts append classified provenance without rewriting evidence or calling Google',async()=>{
 const f=fixture(),previous=f.fetcher;f.fetcher=async(url,options)=>{assert(url.endsWith('/cdn-cgi/access/certs'));return previous(url,options);};const {record}=await (await importHistorical(f,historicalSubmission())).json();
 const body={contacts:[{kind:'institutional',email:'Researcher@university.example'},{kind:'alternate',email:'researcher@gmail.com'}],source:'Supplied by the data custodian'};
 const response=await review(f,'historical/'+record.id+'/contacts',sam,body);assert.equal(response.status,200);const result=await response.json();assert.equal(result.permissionsChanged,false);assert.equal(result.annotation.verified,false);assert.equal(result.annotation.recorded_by,sam);assert.equal(result.annotation.contacts.find(c=>c.kind==='institutional').email,'researcher@university.example');
 assert.equal((await (await review(f,'historical/'+record.id+'/contacts',sam,body)).json()).replayed,true);assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM access_events WHERE event='historical_contacts_recorded'").get().n,1);
 const detail=await (await review(f,'historical/'+record.id,sean)).json();assert.equal(detail.record.recipient_email,null);assert.equal(detail.record.signature_sha256,record.signature_sha256);assert.equal(detail.contact_annotation.contacts.length,2);assert.equal(f.permissions.length,0);
 await review(f,'historical/'+record.id+'/contacts',sean,{contacts:[{kind:'institutional',email:'new@university.example'}],source:'Corrected by administrator'});assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM access_events WHERE event='historical_contacts_recorded'").get().n,2);
});
test('historical contact updates reject unauthorised actors, invalid and duplicate addresses',async()=>{
 const f=fixture(),{record}=await (await importHistorical(f,historicalSubmission())).json();const path='historical/'+record.id+'/contacts';const valid={contacts:[{kind:'alternate',email:'person@example.org'}],source:'Owner supplied'};assert.equal((await review(f,path,'intruder@example.org',valid)).status,401);
 for(const body of [{...valid,source:''},{...valid,contacts:[]},{...valid,contacts:[{kind:'owner',email:'person@example.org'}]},{...valid,contacts:[{kind:'alternate',email:'invalid'}]},{...valid,contacts:[...valid.contacts,...valid.contacts]}])assert.equal((await review(f,path,sam,body)).status,400);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM access_events WHERE event='historical_contacts_recorded'").get().n,0);
});

test('historical affiliations are searchable metadata with append-only provenance', async () => {
  const f = fixture();
  const original = historicalSubmission();
  original.set('institution', 'Original University');
  const {record} = await (await importHistorical(f, original)).json();
  const path = 'historical/' + record.id;
  const list = async () => (await (await review(f, 'historical')).json()).records[0];
  assert.equal((await list()).institution, 'Original University');
  assert.equal((await list()).institution_basis, null);

  f.fetcher = async url => {
    assert(url.endsWith('/cdn-cgi/access/certs'), 'Affiliation recording must only fetch Access signing keys');
    return Response.json({keys: [jwk]});
  };
  const inferred = {institution: 'Fixture Institute', basis: 'email_domain', source: 'Supplied domain'};
  const save = await review(f, path + '/institution', sam, inferred);
  assert.equal(save.status, 200);
  assert.equal((await save.json()).annotation.recorded_by, sam);
  assert.equal((await list()).institution_basis, 'email_domain');
  assert.equal((await (await review(f, path + '/institution', sam, inferred)).json()).replayed, true);

  const verified = {...inferred, basis: 'institutional_reference', source: 'Official affiliation page'};
  assert.equal((await review(f, path + '/institution', sean, verified)).status, 200);
  const detail = await (await review(f, path)).json();
  assert.equal(detail.record.institution, 'Original University');
  assert.equal(detail.record.signature_sha256, record.signature_sha256);
  assert.equal(detail.institution_annotation.recorded_by, sean);
  assert.equal(detail.institution_annotation.source, verified.source);
  assert.equal((await list()).institution, verified.institution);
  assert.equal((await list()).institution_basis, verified.basis);
  const events = detail.events.filter(event => event.event === 'historical_institution_recorded');
  assert.deepEqual(events.map(event => JSON.parse(event.details_json).basis), ['email_domain', 'institutional_reference']);
  assert(events.every(event => JSON.parse(event.details_json).permissionsChanged === false));
});

test('historical affiliation writes require an authorised same-origin administrator and evidence', async () => {
  const f = fixture();
  const {record} = await (await importHistorical(f, historicalSubmission())).json();
  const path = 'historical/' + record.id + '/institution';
  const body = {institution: 'Fixture Institute', basis: 'administrator', source: 'Administrator confirmation'};
  assert.equal((await review(f, path, 'intruder@example.org', body)).status, 401);
  const crossOrigin = new Request(origin + '/api/review/' + path, {
    method: 'POST',
    headers: {'Cf-Access-Jwt-Assertion': await token(sam), Origin: 'https://elsewhere.example', 'content-type': 'application/json'},
    body: JSON.stringify(body)
  });
  assert.equal((await accessApi(crossOrigin, f.env, f.fetcher)).status, 403);
  for (const invalid of [{...body, institution: ''}, {...body, source: ' '}, {...body, basis: 'guess'}]) {
    assert.equal((await review(f, path, sam, invalid)).status, 400);
  }
  const result = await (await review(f, 'historical/' + record.id)).json();
  assert.equal(result.institution_annotation, null);
});
