const $ = id => document.getElementById(id);
let current;
let historicalId;
let selection = 0;
let refreshVersion = 0;
let records = [];
let recordsLoaded = false;

const statusLabels = new Map([
  ['pending', 'Pending review'],
  ['approved', 'Awaiting delivery'],
  ['delivering', 'Delivering'],
  ['delivered', 'Delivered'],
  ['delivery_error', 'Delivery issue'],
  ['denied', 'Denied'],
  ['historical', 'Historical']
]);
const affiliationLabels = new Map([
  ['administrator', 'Confirmed by an administrator'],
  ['institutional_reference', 'Institutional reference'],
  ['email_domain', 'Email domain only · unconfirmed']
]);
const attentionStatuses = new Set(['pending', 'approved', 'delivery_error']);
const recordDate = new Intl.DateTimeFormat('en-GB', {dateStyle: 'medium', timeZone: 'UTC'});

function formatDate(value) {
  return value && Number.isFinite(Date.parse(value)) ? recordDate.format(new Date(value)) : 'Unknown';
}

function secondary(text) {
  const line = document.createElement('span');
  line.className = 'record-secondary';
  line.textContent = text;
  return line;
}

function matchingRecord(record, filter, query) {
  const matchesFilter = filter === 'all'
    || (filter === 'attention' && attentionStatuses.has(record.status))
    || (filter === 'requests' && record.status !== 'historical')
    || filter === record.status;
  return matchesFilter && [record.applicant_name, record.institution]
    .some(value => value?.toLocaleLowerCase('en-GB').includes(query));
}

function renderRecords() {
  if (!recordsLoaded) return;
  const query = $('record-query').value.trim().toLocaleLowerCase('en-GB');
  const filter = $('record-filter').value;
  const shown = records.filter(record => matchingRecord(record, filter, query));
  $('record-count').textContent = shown.length === records.length
    ? `${records.length} ${records.length === 1 ? 'record' : 'records'}`
    : `${shown.length} of ${records.length} records`;
  const body = $('record-results');
  if (!shown.length) {
    body.replaceChildren(document.createElement('tr'));
    const cell = body.rows[0].insertCell();
    cell.colSpan = 4;
    cell.className = 'record-empty';
    cell.textContent = records.length ? 'No records match your search or filter.' : 'No access records yet.';
    return;
  }
  body.replaceChildren(...shown.map(renderRecord));
}

function renderRecord(record) {
  const historical = record.status === 'historical';
  const row = document.createElement('tr');
  const applicant = document.createElement('th');
  applicant.scope = 'row';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'open-record';
  button.dataset.recordId = record.id;
  button.textContent = record.applicant_name;
  button.setAttribute('aria-controls', 'detail');
  button.setAttribute('aria-expanded', String(record.id === (current?.id || historicalId)));
  button.onclick = () => historical ? selectHistorical(record.id, true) : select(record.id, true);
  applicant.append(button);
  if (record.institution) {
    const qualifier = record.institution_basis === 'email_domain' ? ' · unconfirmed' : '';
    applicant.append(secondary(record.institution + qualifier));
  }
  row.append(applicant);

  const state = document.createElement('span');
  state.className = 'record-status';
  state.dataset.status = record.status;
  state.textContent = statusLabels.get(record.status) ?? record.status;
  row.insertCell().append(state);

  const date = row.insertCell();
  date.textContent = formatDate(historical ? record.document_date : record.created_at);
  date.append(secondary(historical ? 'Date on form' : 'Submitted'));

  const review = row.insertCell();
  review.textContent = historical ? record.approved_by : record.reviewer_email || 'Awaiting review';
  if (historical) {
    const approval = record.approval_date ? ' · ' + formatDate(record.approval_date) : '';
    review.append(secondary('Reported approval' + approval));
  } else if (record.reviewed_at) {
    review.append(secondary(formatDate(record.reviewed_at)));
  }
  return row;
}

function updateSelection() {
  for (const button of $('record-results').querySelectorAll('.open-record')) {
    button.setAttribute('aria-expanded', String(button.dataset.recordId === (current?.id || historicalId)));
  }
}

function startSelection() {
  current = null;
  historicalId = null;
  $('detail').hidden = true;
  updateSelection();
  return ++selection;
}

function finishSelection(focus) {
  $('detail').hidden = false;
  updateSelection();
  if (focus) $('applicant').focus();
}

$('record-query').addEventListener('input', renderRecords);
$('record-filter').addEventListener('change', renderRecords);
$('close-record').onclick = () => {
  const id = current?.id || historicalId;
  startSelection();
  const button = Array.from($('record-results').querySelectorAll('.open-record'))
    .find(button => button.dataset.recordId === id);
  (button || $('record-query')).focus();
};

function status(text){$('admin-status').textContent=text;}
async function api(path,options={}){const response=await fetch('/api/review/'+path,{...options,credentials:'same-origin',cache:'no-store'});if(!response.headers.get('content-type')?.includes('application/json'))throw Error('Sign in through the configured Cloudflare Access application.');const data=await response.json();if(!response.ok)throw Error(data.error||'Operation failed');return data;}
async function refresh() {
  const button = $('reload');
  const version = ++refreshVersion;
  button.disabled = true;
  try {
    const [data, archive] = await Promise.all([api('requests'), api('historical')]);
    if (version !== refreshVersion) return;
    records = [
      ...data.requests,
      ...archive.records.map(record => ({...record, status: 'historical'}))
    ].sort((a, b) => (b.created_at || b.document_date || '').localeCompare(a.created_at || a.document_date || ''));
    recordsLoaded = true;
    renderRecords();
    status('Signed in as ' + data.actor + (data.delivery_enabled ? '' : ' · Drive delivery is not configured'));
  } catch (error) {
    if (version !== refreshVersion) return;
    if (!recordsLoaded) $('record-results').querySelector('td').textContent = 'Unable to load access records.';
    status(error.message);
  } finally {
    if (version === refreshVersion) button.disabled = false;
  }
}
async function select(id, focus = false) {
 const version = startSelection();
 try {
 const data = await api('requests/' + id);
 if (version !== selection) return;
 current = data.request;$('historical-institution').hidden=true;$('historical-contacts').hidden=true;$('decision-form').hidden=false;$('applicant').textContent=current.applicant_name;const fields=[['Institutional email',current.recipient_email],['Institution',current.institution],['Intended use',current.intended_use],['Release',current.release_id],['Agreement',current.agreement_version],['Status',current.status],['Reviewer',current.reviewer_email||'Not reviewed'],['Review note',current.review_note||'No note'],['Delivery issue',current.delivery_error||'None recorded'],['Permission',current.permission_id||'Not granted']];$('request-fields').replaceChildren(...fields.flatMap(([key,value])=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=key;dd.textContent=value;return [dt,dd];}));$('signature-hash').textContent='Signed PDF SHA-256: '+(current.signature_sha256||'Not available');$('evidence').href='/api/review/requests/'+id+'/evidence';$('signature-checked').checked=false;$('identity-checked').checked=false;$('review-note').value='';$('approve').disabled=current.status!=='pending'||!data.delivery_enabled;$('deny').disabled=current.status!=='pending';$('retry').disabled=!['approved','delivery_error','delivering'].includes(current.status)||!data.delivery_enabled;renderHistory(data.events);
 finishSelection(focus);
 } catch (error) {
   if (version === selection) status(error.message);
 }
}
function renderHistory(events){$('history').replaceChildren(...events.map(e=>{const p=document.createElement('p');p.className='audit-event';p.textContent=`${e.created_at} · ${e.actor} [${e.actor_kind}] · ${e.event} · ${e.details_json}`;return p;}));}
async function action(kind){if(!current)return;const id=current.id;const version=selection;const approve=kind==='approve';if(approve&&(!$('signature-checked').checked||!$('identity-checked').checked)){status('Verify both the signed agreement and institutional identity before approval.');return;}for(const b of $('decision-form').querySelectorAll('button'))b.disabled=true;try{const data=await api('requests/'+id+'/'+(kind==='retry'?'retry':'decision'),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({decision:kind,note:$('review-note').value,signatureChecked:$('signature-checked').checked,identityChecked:$('identity-checked').checked})});await refresh();if(version===selection)await select(id);status(data.message||'Recorded status: '+data.request.status.replaceAll('_',' '));}catch(e){status(e.message);if(version===selection)await select(id);}}
$('approve').onclick=()=>action('approve');$('deny').onclick=()=>action('deny');$('retry').onclick=()=>action('retry');$('reload').onclick=refresh;
$('export-audit').onclick=async()=>{try{const events=[];let after=0,through;for(;;){const query=new URLSearchParams({after:String(after)});if(through!==undefined)query.set('through',through);const data=await api('audit?'+query);through=data.through;events.push(...data.events);if(data.next_cursor===null)break;after=data.next_cursor;}const url=URL.createObjectURL(new Blob([JSON.stringify({snapshot_through:through,events},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='qub-pheo-access-audit.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){status(e.message);}};
refresh();

$('check-connection').onclick=async()=>{const button=$('check-connection');button.disabled=true;try{const {drive}=await api('connection-check',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});status(`Drive connected: ${drive.folderName||drive.folderId} · ${drive.canShare?'sharing permitted':'sharing unavailable'} · ${drive.restricted?'restricted access':'WARNING: broad sharing detected'} · service role ${drive.serviceRole||'not returned'} · no permissions changed`);}catch(e){status(e.message);}finally{button.disabled=false;}};

async function selectHistorical(id, focus = false) {
  const keepInstitutionOpen = historicalId === id && $('historical-institution').open;
  const version = startSelection();
  try {
    const data = await api('historical/' + id);
    if (version !== selection) return;
    const r = data.record;
    const contact = data.contact_annotation;
    const affiliation = data.institution_annotation;
    const institutional = (contact?.contacts || []).filter(c => c.kind === 'institutional').map(c => c.email);
    const alternates = (contact?.contacts || []).filter(c => c.kind === 'alternate').map(c => c.email);
    historicalId = id;
    $('contact-save-status').textContent = '';
    $('historical-contacts').hidden = false;
    const contactForm = $('historical-contacts');
    contactForm.elements.institutional_email.value = institutional.join(', ');
    contactForm.elements.alternate_emails.value = alternates.join(', ');
    contactForm.elements.contact_source.value = contact?.source || '';

    $('historical-institution').hidden = false;
    $('historical-institution').open = keepInstitutionOpen;
    $('institution-save-status').textContent = '';
    const institutionForm = $('institution-form');
    institutionForm.elements.institution.value = affiliation?.institution || r.institution || '';
    institutionForm.elements.basis.value = affiliation?.basis || '';
    institutionForm.elements.source.value = affiliation?.source || '';

    $('decision-form').hidden = true;
    $('applicant').textContent = r.applicant_name + ' · historical record';
    const institutionQualifier = affiliation?.basis === 'email_domain' ? ' · unconfirmed' : '';
    const fields = [
      ['Contact email on original record', r.recipient_email || 'Unknown — not inferred'],
      ['Reported institutional email', institutional.join(', ') || 'Not recorded'],
      ['Reported alternate emails', alternates.join(', ') || 'Not recorded'],
      ['Contact provenance', contact
        ? contact.source + ' · recorded by ' + contact.recorded_by + ' at ' + contact.recorded_at + ' · mailbox and Drive identity not verified'
        : 'No supplementary contact information'],
      ['Institution', affiliation ? affiliation.institution + institutionQualifier : r.institution || 'Unknown']
    ];
    if (affiliation) {
      fields.push(
        ['Institution on original record', r.institution || 'Unknown'],
        ['Institution evidence', affiliationLabels.get(affiliation.basis) + ' · ' + affiliation.source
          + ' · recorded by ' + affiliation.recorded_by + ' at ' + affiliation.recorded_at]
      );
    }
    fields.push(
      ['Original filename', r.original_filename],
      ['Date on form', r.document_date || 'Unknown'],
      ['Historically approved by', r.approved_by + ' (reported historical approval)'],
      ['Approval date', r.approval_date || 'Unknown'],
      ['Data shared by', r.shared_by + ' (reported historical sharing)'],
      ['Sharing date', r.sharing_date || 'Unknown'],
      ['Source / attribution', r.source_reference],
      ['Evidence notes', r.notes || 'None recorded'],
      ['Imported by', r.imported_by],
      ['Imported at', r.imported_at],
      ['Delivery action', 'None — archival import does not change Drive permissions']
    );
    $('request-fields').replaceChildren(...fields.flatMap(([key, value]) => {
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = key;
      dd.textContent = value;
      return [dt, dd];
    }));
    $('signature-hash').textContent = 'Original PDF SHA-256: ' + r.signature_sha256;
    $('evidence').href = '/api/review/historical/' + id + '/evidence';
    renderHistory(data.events);
    finishSelection(focus);
  } catch (error) {
    if (version === selection) status(error.message);
  }
}

$('institution-form').onsubmit = async event => {
  event.preventDefault();
  if (!historicalId) return;
  const id = historicalId;
  const {institution, basis, source} = Object.fromEntries(new FormData(event.currentTarget));
  const button = $('save-institution');
  button.disabled = true;
  try {
    await api('historical/' + id + '/institution', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({institution, basis, source})
    });
    await refresh();
    if (historicalId !== id) return;
    await selectHistorical(id);
    if (historicalId === id) $('institution-save-status').textContent = 'Institution saved in the audit trail.';
  } catch (error) {
    if (historicalId === id) $('institution-save-status').textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

$('historical-form').onsubmit=async event=>{event.preventDefault();const button=$('import-historical');button.disabled=true;try{
 const data=await api('historical',{method:'POST',body:new FormData(event.currentTarget)});
 $('historical-import-status').textContent=(data.replayed?'Existing record found; duplicate avoided.':'Historical record archived.')+' No Drive permissions changed.';
 await refresh();await selectHistorical(data.record.id, true);
 }catch(e){$('historical-import-status').textContent=e.message;}finally{button.disabled=false;}};

$('historical-contacts').onsubmit=async event=>{event.preventDefault();if(!historicalId)return;const id=historicalId,form=event.currentTarget,contacts=[];if(form.elements.institutional_email.value.trim())contacts.push({kind:'institutional',email:form.elements.institutional_email.value});for(const email of form.elements.alternate_emails.value.split(',').map(s=>s.trim()).filter(Boolean))contacts.push({kind:'alternate',email});const button=$('save-historical-contacts');button.disabled=true;try{await api('historical/'+id+'/contacts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({contacts,source:form.elements.contact_source.value})});if(historicalId!==id)return;await selectHistorical(id);if(historicalId!==id)return;$('contact-save-status').textContent='Contact information recorded in the audit trail. No invitations or permissions changed.';}catch(e){$('contact-save-status').textContent=e.message;}finally{button.disabled=false;}};
