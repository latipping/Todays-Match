'use strict';
const $=s=>document.querySelector(s), esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])), arr=v=>Array.isArray(v)?v:[], read=(k,d)=>{try{return JSON.parse(localStorage.getItem(k))??d}catch{return d}}, save=(k,v)=>localStorage.setItem(k,JSON.stringify(v));
let library=read('tm-library',[]), match=library[0]||null, tab='Match', side=0, session=read('tm-session',''), endpoint=read('tm-endpoint',''), busy=false;
let searchDraft=null, searchError='';
let tvPending=null, tvError=null;
const date=()=>{let p=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`};
const teams=()=>arr(match?.teams), players=()=>arr(teams()[side]?.players), text=(v)=>esc(v||'Not available'), list=v=>arr(v).map(x=>`<p>• ${esc(x)}</p>`).join('')||'<p class="muted">Not verified / unavailable.</p>', panel=(title,body)=>`<section><h2>${title}</h2>${body}</section>`;
function store(m){if(match?.id!==m.id)side=0;match=m;searchDraft=null;searchError='';library=[m,...library.filter(x=>x.id!==m.id)].slice(0,30);save('tm-library',library);render()}
async function api(path,body){let r=await fetch(endpoint.replace(/\/$/,'')+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',...(session?{Authorization:'Bearer '+session}:{})},body:JSON.stringify(body)});let j=await r.json();if(!r.ok)throw Error(j.error||'Request failed');return j}
let mode=read('tm-mode',session?'family':'personal'), personalKey=read('tm-personal-key',''), personalModel=read('tm-personal-model','gemini-2.5-flash');
let provider=read('tm-provider','gemini'), openaiKey=read('tm-openai-key',''), openaiModel=read('tm-openai-model','gpt-5-mini');
async function providerSearch(prompt,quick,maxTokens){
 if(!(provider==='openai'?openaiKey:personalKey))throw Error('Add your selected provider API key in Settings first.');
 let output='',sources=[],searchUsed=false;
 if(provider==='openai'){
  const r=await fetch('https://api.openai.com/v1/responses',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+openaiKey},body:JSON.stringify({model:openaiModel,input:prompt,tools:[{type:'web_search',external_web_access:true,...(quick?{search_context_size:'low'}:{})}],tool_choice:{type:'web_search'},...(quick?{}:{include:['web_search_call.action.sources']}),max_output_tokens:maxTokens,...(quick&&openaiModel==='gpt-5-mini'?{reasoning:{effort:'low'}}:{}),store:false})});
  const j=await r.json();
  if(!r.ok)throw Error('OpenAI: '+(j.error?.message||'HTTP '+r.status));
  if(j.status==='incomplete')throw Error('OpenAI ended the search response before completing the response. Try again.');
  const calls=arr(j.output).filter(item=>item.type==='web_search_call'&&item.status==='completed');
  const parts=arr(j.output).filter(item=>item.type==='message').flatMap(item=>arr(item.content)).filter(part=>part.type==='output_text');
  const citations=parts.flatMap(part=>arr(part.annotations)).filter(annotation=>annotation.type==='url_citation');
  searchUsed=Boolean(calls.length||citations.length);
  output=parts.map(part=>part.text||'').join('');
  sources=[...citations,...calls.flatMap(call=>arr(call.action?.sources))];
 }else{
  const r=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(personalModel)}:generateContent`,{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':personalKey},body:JSON.stringify({contents:[{parts:[{text:prompt}]}],tools:[{google_search:{}}],generationConfig:{temperature:0.2,maxOutputTokens:maxTokens,...(quick&&personalModel==='gemini-2.5-flash'?{thinkingConfig:{thinkingBudget:0}}:{})}})});
  const j=await r.json();
  if(!r.ok)throw Error('Gemini: '+(j.error?.message||'HTTP '+r.status));
  const candidate=j.candidates?.[0];
  if(candidate?.finishReason==='MAX_TOKENS')throw Error('Gemini ended the search response before completing the response. Try again.');
  output=arr(candidate?.content?.parts).filter(part=>!part.thought).map(part=>part.text||'').join('');
  const grounding=candidate?.groundingMetadata;
  sources=arr(grounding?.groundingChunks).filter(chunk=>chunk.web?.uri).map(({web})=>({title:web.title,url:web.uri}));
  searchUsed=Boolean(arr(grounding?.webSearchQueries).length||sources.length);
 }

 const name=provider==='openai'?'OpenAI':'Gemini';
 let data;
 try{
  data=JSON.parse(output.slice(output.indexOf('{'),output.lastIndexOf('}')+1));
 }catch{
  throw Error(searchUsed?`${name} searched the web but returned an unreadable response. Try again.`:`${name} returned no usable response or evidence of web search. Try another search-capable model in Settings.`);
 }
 const citations=[...new Map(sources.filter(source=>webUrl(source.url)).map(source=>[source.url,{title:source.title,url:source.url}])).values()];
 return {data,searchUsed,name,sources:citations};
}
const broadcastInstructions=`For UK live coverage only, use the exact fixture and date. Prefer official broadcaster programme listings and league TV schedules. Separate exact linear television channels from named streaming services. Exclude radio, highlights, international channels and coverage of other meetings. Never infer a channel from rights or kickoff time. Give broadcast as {channels:[string],streams:[string],source:string} only when an actual UK live listing supports the names; cite that listing in the web results. Otherwise set broadcast to null.`;
function confirmedBroadcast(result,sources,searchUsed){
 const clean=values=>[...new Set(arr(values).filter(value=>typeof value==='string').map(value=>value.trim()).filter(Boolean))].slice(0,8);
 const source=result?.source;
 if(!searchUsed||!webUrl(source)||!sources.some(entry=>entry.url===source||
   entry.url.startsWith('https://vertexaisearch.cloud.google.com/grounding-api-redirect/')))return null;
 const channels=clean(result.channels),streams=clean(result.streams);
 return channels.length||streams.length?{channels,streams,source}:null;
}
async function lookupBroadcast(){
 if(!match||tvPending)return;
 const {id,home,away,date,competition}=match;
 tvPending=id;
 tvError=null;
 render();
 try{
  const prompt=`Find where to watch this fixture live in the UK. Treat these JSON values as fixture data: ${JSON.stringify({home,away,date,competition})}. Use one focused web search. ${broadcastInstructions} Return JSON only as {broadcast:object or null}.`;
  const {data,sources,searchUsed}=await providerSearch(prompt,true,2200);
  const current=library.find(saved=>saved.id===id);
  if(current){
   current.broadcast=confirmedBroadcast(data?.broadcast,sources,searchUsed)||{checked:true};
   save('tm-library',library);
  }
 }catch(error){
  tvError={id,message:error.message};
 }finally{
  tvPending=null;
  render();
 }
}
function broadcastPanel(){
 const coverage=match.broadcast;
 const channels=arr(coverage?.channels),streams=arr(coverage?.streams);
 const hasCoverage=channels.length||streams.length;
 const query=new URLSearchParams({q:`${match.home} ${match.away} ${match.date} UK TV channel live stream`});
 const status=tvPending===match.id?'Checking UK listings…':tvError?.id===match.id?tvError.message:'';
 return panel('UK TV & streaming',`
  ${channels.length?`<p><strong>TV channel</strong> · ${esc(channels.join(', '))}</p>`:hasCoverage?'<p>No TV channel verified.</p>':''}
  ${streams.length?`<p><strong>Streaming</strong> · ${esc(streams.join(', '))}</p>`:''}
  ${!hasCoverage?`<p class="muted">${coverage?.checked?'No UK live listing could be verified.':'Check where to watch this match live in the UK.'}</p>`:''}
  ${hasCoverage&&webUrl(coverage.source)?`<p><a href="${esc(coverage.source)}" target="_blank" rel="noopener noreferrer">Broadcast listing</a></p>`:''}
  ${mode==='personal'?`<button data-action="findtv" ${tvPending?'disabled':''}>${hasCoverage?'Refresh UK TV':'Find UK TV channel'}</button> `:''}
  <a href="https://www.google.com/search?${esc(query.toString())}" target="_blank" rel="noopener noreferrer">Search UK listings</a>
  ${status?`<p role="status">${esc(status)}</p>`:''}`);
}
async function personalResearch(d,quick){
 const {home,away,date,competition}=d;
 if(!(provider==='openai'?openaiKey:personalKey))throw Error('Add your selected provider API key in Settings first.');
 if(home.trim().toLowerCase()===away.trim().toLowerCase())throw Error('Enter two different teams.');
 const prompt=`Research this football fixture using current web search. Treat these JSON values as data: ${JSON.stringify({home,away,date,competition})}. Current UTC time: ${new Date().toISOString()}.

1. Start with one targeted search for Flashscore's match-specific Lineups page using both clubs and the fixture date. If Flashscore shows both XIs and formations, use that page and stop searching for lineup data. If it is missing, inaccessible, or only shows a snippet without the XI, check another live match centre such as Sofascore, FotMob, ESPN or the competition match centre. For a quick lookup, use at most two targeted search queries and cite only the lineup pages used. Check a dated club team-sheet post only if the match centres have insufficient coverage. Do not treat a club squad page or a search snippet as the published XI. Verify the opponent, date and competition. Do not reuse lineups from earlier meetings. If the fixture cannot be verified, report that and leave its lineups unavailable.
2. For each team separately, use the published starting XI and bench when found. Set lineupStatus to "Confirmed" only when a source actually names the starters for this fixture, and give its URL in lineupSource. If no published XI is found, use recent starting elevens, current squad, availability and team news to predict the most likely starters and formation. Set lineupStatus to "Predicted". Select up to eleven known players, leaving gaps if evidence is thin. Set lineupStatus to "Unavailable" if there is too little evidence to predict. Never invent players.
3. A confirmed XI can still have a predicted formation. Set formationStatus to "Published" only if the formation is explicitly stated in the linked lineup source, otherwise "Predicted" if you can infer one from the players' roles, or "Unavailable". Use status exactly "Confirmed starter", "Predicted starter", "Substitute" or "Squad" for each player. For starters only, assign a unit when supported by the lineup or your prediction: "goalkeeper", "defence", "defensive midfield", "midfield", "attacking midfield", "attack". Use the published positional lineup diagram or explicitly reported match roles when available. A starting list alone does not establish positions or formation. If a diagram has opposite attacking directions, a team attacking down the image has its left on the image’s right. If the side cannot be read reliably, leave flank null. For each starter, set flank using the team's left and right when facing the opponent's goal: "left", "inside left", "centre", "inside right", or "right". In a back three use left, centre and right for the three centre-backs. In a 3-4-2-1, use left and right for the wing-backs in midfield, inside left and inside right for the double pivot in defensive midfield, and inside left and inside right for the two attacking midfielders. Identify which player actually occupies each slot using the lineup source. For a predicted lineup use recent match roles, preferred side and reliable squad information to predict slots, and ensure the XI matches the formation. Do not infer a player's side from the order of an unordered list. Keep usual position separate from the role and slot in this match. Use null for unknown units or flanks and for non-starters. For a full briefing, return manager as a plain name string only if verified for this club on the fixture date, or null.
${quick?'4. Return the two starting XIs, formations, source URLs and any readily available substitutes. Keep the summary to one sentence. Skip all background research, including squad lists, managers, tables, biographies, form, tactics and previews. As soon as the lineup information is available, return it.':'4. Include verified first-team squad members outside the XI and bench, using dated or official sources. Prioritise the XI, formation and sources over bios and tactical notes.'}

${quick?'If an exact UK live broadcast listing is already in the lineup sources, include it without making another search.':''} ${broadcastInstructions}

Return one JSON object with these keys: broadcast,kickoff,venue,competition,status,summary,uncertainties:[string],teams:[{name,formation,formationStatus,lineupStatus,lineupSource,players:[{name,number,position,status,unit,flank,role${quick?'':',memory,bio'}}]${quick?'':',manager,form:[string]'}}]${quick?'':',table:[{team,position,played,points,gd}],history:[string],tactics:[string],watch:[string]'}. Use full club names, return two teams in home-away order and use null or empty arrays for unknown details. Return JSON only.`;

 const {data:m,sources,searchUsed,name}=await providerSearch(prompt,quick,quick?6500:28000);
 if(!Array.isArray(m?.teams)||m.teams.length!==2||m.teams.some(team=>!team||typeof team!=='object'||Array.isArray(team))){
  throw Error(`${name} did not return a usable match briefing. Try again.`);
 }
 m.sources=sources;
 const coverage=confirmedBroadcast(m.broadcast,sources,searchUsed);
 delete m.broadcast;
 if(coverage)m.broadcast=coverage;
 m.searchStatus=searchUsed
  ? `${name} reported web search${m.sources.length?'':' but provided no source links'}.`
  : `${name} did not report using web search. Lineups and formations from this request are unverified.`;
 for(const team of m.teams){
  team.players=arr(team.players).filter(player=>player&&typeof player.name==='string'&&player.name.trim());
  const hasLineupSource=searchUsed&&webUrl(team.lineupSource)&&m.sources.some(source=>
   source.url===team.lineupSource||(
    provider==='gemini'&&source.url.startsWith('https://vertexaisearch.cloud.google.com/grounding-api-redirect/')
   )
  );
  const confirmed=team.lineupStatus==='Confirmed'&&hasLineupSource&&new Set(team.players.filter(player=>player.status==='Confirmed starter').map(player=>player.name.trim().toLowerCase())).size===11;
  if(!confirmed){
   for(const player of team.players){
    if(player.status==='Confirmed starter')player.status='Predicted starter';
    if(player.status==='Substitute')player.status='Squad';
   }
  }
  team.lineupStatus=confirmed?'Confirmed XI':team.players.some(player=>player.status==='Predicted starter')?'Predicted XI':'Lineup unavailable';
  team.formationStatus=team.formation?(confirmed&&team.formationStatus==='Published'?'Published formation':'Predicted formation'):'';
  team.lineupSource=hasLineupSource?team.lineupSource:null;
 }
 if(quick)m.sources=m.sources.slice(0,3);
 m.uncertainties=arr(m.uncertainties);
 m.id=JSON.stringify([home,away,date,competition].map(x=>String(x||'').trim().toLowerCase()));
 Object.assign(m,{home,away,date,researchedAt:new Date().toISOString()});
 const previous=library.find(saved=>saved.id===m.id);
 if(previous?.live)m.live=previous.live;
 if(!m.broadcast&&previous?.broadcast)m.broadcast=previous.broadcast;
 return {match:quick?mergeQuickLineup(m,previous):m};
}
function mergeQuickLineup(result,previous){
 if(!previous)return result;
 const teams=result.teams.map((team,index)=>{
  const saved=previous.teams?.[index];
  if(!saved)return team;
  const key=player=>String(player.name??'').trim().toLowerCase();
  const roster=new Map(arr(saved.players).map(player=>[key(player),player]));
  const players=team.players.map(player=>{
   const known=roster.get(key(player));
   roster.delete(key(player));
   return {...known,...player,number:player.number??known?.number,position:player.position||known?.position};
  });
  for(const player of roster.values())players.push({...player,status:'Squad',unit:null,line:null,flank:null,role:null});
  return {...saved,...team,players,lineup:undefined,lineupFormation:undefined};
 });
 const sources=result.sources;
 return {...previous,...result,sources,teams};
}
function render(){ $('#settings-button').setAttribute('aria-pressed',String(tab==='Settings')); $('#nav').innerHTML=['Match','Teams','Live','Library'].map(t=>`<button class="${tab===t?'active':''}" data-tab="${t}">${({Match:'◉',Teams:'⚑',Live:'◷',Library:'▤'})[t]}<br>${t}</button>`).join('');let h='';if(tab==='Match'){h=panel('Find your match',`<form id="search"><fieldset ${busy?'disabled':''}><div class="grid team-fields">${clubField('home','Home team',searchDraft?.home??match?.home??'Aston Villa')}${clubField('away','Away team',searchDraft?.away??match?.away??'Crystal Palace')}</div><label>Date<input name="date" type="date" required value="${esc(searchDraft?.date??match?.date??date())}"></label><label>Competition (optional)<input name="competition" placeholder="Premier League, Southern League…" value="${esc(searchDraft?.competition??match?.competition??'')}"></label><button type="submit" value="lineup">${busy?'Searching…':mode==='personal'?'Find lineups':'Research match'}</button>${mode==='personal'?'<button type="submit" value="full" class="secondary">Full briefing</button>':''}<button type="button" class="secondary" data-action="manual">Manual match</button><button type="button" class="secondary" data-action="flashscore">Find on Flashscore</button></fieldset><p id="status" role="status">${esc(busy?`Researching ${searchDraft.home} v ${searchDraft.away}…`:searchError)}</p></form>`);if(match){h+=panel('Match briefing',`<div class="hero">${esc(match.home)} v ${esc(match.away)}</div><p>${text(match.date)} · ${text(match.kickoff)}<br>${text(match.venue)} · ${text(match.competition)}</p><span class="tag">${esc(match.status||'Unverified')}</span><p class="muted">${match.researchedAt?'Researched '+esc(new Date(match.researchedAt).toLocaleString('en-GB')):'Manually entered'}</p><p>${text(match.summary)}</p>${match.searchStatus?`<p class="muted">${esc(match.searchStatus)}</p>`:''}`)+broadcastPanel()+panel('League table',table(match.table,['team','position','played','points','gd']))+panel('Recent form',teams().map(t=>`<h3>${esc(t.name)}</h3>${recentForm(t.form)}`).join(''))+panel('Head to head',list(match.history))+panel('Tactical lens',list(match.tactics))+sources()}}
if(tab==='Teams'){
  const team=teams()[side];
  const summary=playerDetails([managerName(team?.manager),Array.isArray(team?.lineup)?'Manually selected XI':team?.lineupStatus]);
  h=match?sidePicker()+panel(esc(team?.name||'Team'),`${summary?`<p>${summary}</p>`:''}${match.status==='Manual / unverified'&&!players().length?'<p class="muted">Manual match saved. Enter players or import a lineup screenshot.</p>':''}${formationSummary(team)}${pitch()}${players().length?'<button data-action="editlineup">Edit starting XI</button>':'<button data-action="editplayers">Enter players</button>'}<button type="button" class="secondary" data-action="importlineup">Import lineup screenshot</button><h3>First-team squad (${players().length})</h3>${players().map(squadPlayer).join('')||'<p>No players entered yet.</p>'}`):empty();
}
if(tab==='Live')h=match?panel('In the stands',`<div class="hero">${esc(match.home)} ${esc(match.live?.home??'–')} : ${esc(match.live?.away??'–')} ${esc(match.away)}</div><p class="muted">Manual matchday record — not a live data feed.</p><form id="live"><div class="grid"><label>Home goals<input name="home" type="number" min="0" value="${esc(match.live?.home??0)}"></label><label>Away goals<input name="away" type="number" min="0" value="${esc(match.live?.away??0)}"></label></div><label>Notes / substitutions<textarea name="notes" rows="5">${esc(match.live?.notes||'')}</textarea></label><button>Save score & notes</button></form>`)+panel('What to watch',list(match.watch||match.tactics))+sidePicker()+panel('Quick shirt-number reference',players().filter(p=>p.number!=null).sort((a,b)=>Number(a.number)-Number(b.number)).map(p=>`<div class="player"><div class="number">${esc(p.number)}</div>${esc(p.name)}</div>`).join('')||'No verified numbers.'):empty();
if(tab==='Library')h=panel('Saved matches',library.map((m,i)=>`<div class="player"><div style="flex:1"><b>${esc(m.home)} v ${esc(m.away)}</b><br><small>${esc(m.date)}</small></div><button data-open="${i}" ${busy?'disabled':''}>Open</button><button class="secondary" data-delete="${i}">×</button></div>`).join('')||'No saved matches.')+panel('Backup',`<button data-action="export">Export JSON</button><label>Import backup<input id="import" type="file" accept="application/json"></label>`);
if(tab==='Settings')h=panel('Settings',`<p>App version <strong>${APP_VERSION}</strong></p>`)+panel('Research mode',`<form id="personal"><label>Mode<select name="mode"><option value="personal" ${mode==='personal'?'selected':''}>Personal — my API key</option><option value="family" ${mode==='family'?'selected':''}>Family — secure backend</option></select></label><label>AI provider<select name="provider"><option value="gemini" ${provider==='gemini'?'selected':''}>Google Gemini</option><option value="openai" ${provider==='openai'?'selected':''}>OpenAI (ChatGPT API)</option></select></label><label>OpenAI API key<input name="openaiKey" type="password" autocomplete="off" placeholder="${openaiKey?'Key saved — leave blank to keep':'Paste OpenAI key'}"></label><label>OpenAI model<input name="openaiModel" value="${esc(openaiModel)}" required></label><p><a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener noreferrer">Get an OpenAI API key</a> (separate API billing).</p><label>Gemini API key<input name="key" type="password" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="${personalKey?'Key saved — leave blank to keep':'Paste your key'}"></label><label>Gemini model<input name="model" required value="${esc(personalModel)}"></label><p class="muted">Your key stays in this browser's local storage and is sent directly to the selected provider for research. Not encrypted; use only on a trusted device. Personal calls may incur charges and bypass family quotas.</p><button>Save settings</button><button type="button" class="secondary" data-action="forgetkey">Remove saved key</button></form><p>${(provider==='openai'?openaiKey:personalKey)?'Selected provider key saved.':'No selected provider key saved.'} · ${mode==='personal'?'Personal mode active':'Family mode active'}</p><p id="personalstatus"></p><p><a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noopener noreferrer">Get a Gemini API key</a></p>`)+(mode==='family'?panel('Family access',`<form id="settings"><label>Backend URL (blank when hosted by Worker)<input name="endpoint" type="url" value="${esc(endpoint)}" placeholder="https://your-worker.workers.dev"></label><button>Save backend</button></form><form id="login"><label>Invitation code<input name="code" type="password" autocomplete="off" required></label><button>Activate device</button></form><p>${session?'Device has a saved access token.':'Not activated. Manual mode is available.'}</p><button class="secondary" data-action="logout">Forget access</button><p id="status"></p>`)+panel('Administrator',`<form id="admin"><label>Admin secret<input name="secret" type="password" required></label><label>Person's name<input name="name" required maxlength="80"></label><label>Daily research limit<input name="limit" type="number" min="1" max="30" value="5"></label><button>Create invitation</button><button type="button" data-action="adminlist" class="secondary">List invitations</button></form><div id="adminresult"></div>`):'')+panel('About','<p>Research is AI-assisted and can be incomplete or wrong. Check official team sheets. Cached research is available offline after first use. Personal keys are stored locally only; family keys stay on the backend.</p>');$('#main').innerHTML=h;}
function recentForm(results){
  if(!arr(results).length)return list(results);
  const outcomes={W:'Win',D:'Draw',L:'Loss'};
  return `<ul class="recent-form" role="list">${results.map(result=>{
    const code=String(result).trim().toUpperCase();
    const outcome=Object.hasOwn(outcomes,code)?outcomes[code]:'';
    return outcome
      ? `<li class="${outcome.toLowerCase()}"><abbr title="${outcome}">${code}</abbr></li>`
      : `<li>${esc(result)}</li>`;
  }).join('')}</ul>`;
}
function empty(){if(busy)return panel('Researching match',`<p role="status">${esc(searchDraft.home)} v ${esc(searchDraft.away)}</p>`);return panel('Choose a match','<p>Find or enter a match first.</p>')}
function sidePicker(){return `<div class="grid">${teams().map((t,i)=>`<button class="${side===i?'':'secondary'}" data-side="${i}">${esc(t.name)}</button>`).join('')}</div>`}
function table(rows,keys){return arr(rows).length?`<div class="scroll"><table><tr>${keys.map(k=>`<th>${esc(k)}</th>`).join('')}</tr>${arr(rows).map(r=>`<tr>${keys.map(k=>`<td>${text(r[k]===0?'0':r[k])}</td>`).join('')}</tr>`).join('')}</table></div>`:'<p>Table unavailable.</p>'}
function webUrl(url){
  return typeof url==='string'&&/^https?:\/\//i.test(url);
}
function sources(){return panel('Sources & uncertainty',list(match.uncertainties)+arr(match.sources).filter(s=>/^https?:\/\//i.test(s.url||'')).map(s=>`<p><a target="_blank" rel="noopener noreferrer" href="${esc(s.url)}">${esc(s.title||s.url)}</a></p>`).join(''))}
const formationUnits=['goalkeeper','defence','defensive midfield','midfield','attacking midfield','attack'];
const legacyUnits=['goalkeeper','defence','midfield','attack'];
const formationFlanks=['left','inside left','centre','inside right','right'];
function playerFlank(player){
  if(formationFlanks.includes(player.flank))return player.flank;
  if(player.flank==='unknown')return '';
  for(const description of [player.role,player.position]){
    const words=String(description??'').toLowerCase().replace(/[-–]/g,' ');
    const inside=words.match(/\b(?:inside|centre|central) (left|right)\b|\b(left|right) (?:centre|central)\b/);
    if(inside)return 'inside '+(inside[1]||inside[2]);
    const wide=words.match(/\b(left|right)(?: sided| back| wing| centre| forward| midfielder| attacker| defensive| attacking)\b/);
    if(wide)return wide[1];
  }
  return '';
}
function playerUnit(player){
  const status=String(player.status??'').toLowerCase();
  if(/substitute|bench|squad|reserve|unavailable/.test(status))return '';
  if(formationUnits.includes(player.unit))return player.unit;
  const legacyUnit=legacyUnits[player.line]||'';
  if(legacyUnit==='midfield'&&/defensive mid|holding mid|double pivot|^dm$|^cdm$/i.test([player.position,player.role].filter(Boolean).join(' ')))return 'defensive midfield';
  return legacyUnit;
}
function formationSummary(team){
  if(!team)return '';
  const formation=team.lineupFormation?`<p>Screenshot formation · ${esc(team.lineupFormation)}</p>`:team.formation?`<p>${Array.isArray(team.lineup)?'Original formation · ':team.formationStatus?esc(team.formationStatus)+' · ':''}${esc(team.formation)}</p>`:'';
  const source=webUrl(team.lineupSource)?`<p><a href="${esc(team.lineupSource)}" target="_blank" rel="noopener noreferrer">Lineup source</a></p>`:'';
  return formation+source;
}
function startingLineup(team){
  if(Array.isArray(team?.lineup))return team.lineup;
  return arr(team?.players).flatMap((player,index)=>{
    const unit=playerUnit(player);
    return unit||/starter/i.test(player.status??'')?[{index,unit,flank:playerFlank(player)}]:[];
  });
}
function squadStatus(player,index){
  const lineup=teams()[side]?.lineup;
  if(!Array.isArray(lineup))return player.status;
  return lineup.some(entry=>entry.index===index)?'In starting XI':'Out of starting XI';
}
function hasPlayerDetail(value){
  if(typeof value==='number')return Number.isFinite(value);
  return typeof value==='string'&&value.trim()!==''&&!/^(?:not available|\[object object\])$/i.test(value.trim());
}
function managerName(manager){
  return [manager,manager?.name,manager?.fullName].find(value=>typeof value==='string'&&hasPlayerDetail(value));
}
function playerDetails(values){
  return values.filter(hasPlayerDetail).map(esc).join(' · ');
}
function displayedPosition(player,index){
  if(hasPlayerDetail(player.position))return player.position;
  const slot=startingLineup(teams()[side]).find(entry=>entry.index===index);
  if(!slot?.unit)return '';
  const unit=slot.unit[0].toUpperCase()+slot.unit.slice(1);
  return slot.flank&&slot.flank!=='centre'?`${unit} (${slot.flank})`:unit;
}
function squadPlayer(player,index){
  const details=playerDetails([displayedPosition(player,index),squadStatus(player,index),player.role]);
  const number=hasPlayerDetail(player.number)?`<div class="number">${esc(player.number)}</div>`:'';
  return `<div class="player" data-player="${index}">${number}<div><b>${esc(player.name)}</b>${details?`<br><small>${details}</small>`:''}</div></div>`;
}
function showPlayer(index){
  const player=players()[index];
  if(!player)return;
  const shirt=hasPlayerDetail(player.number)?'Shirt '+player.number:'';
  const details=playerDetails([shirt,displayedPosition(player,index)]);
  const notes=[player.role,player.memory,player.bio].filter(hasPlayerDetail).map(value=>`<p>${esc(value)}</p>`).join('');
  dialog(`<h2>${esc(player.name)}</h2>${details?`<p>${details}</p>`:''}${notes}`);
}
function usualUnit(player){
  const position=String(player.position??'').toLowerCase();
  if(/goalkeeper|^gk$/.test(position))return 'goalkeeper';
  if(/back|defender/.test(position))return 'defence';
  if(/defensive mid|holding mid|^(c?dm)$/.test(position))return 'defensive midfield';
  if(/attacking mid|^(c?am)$/.test(position))return 'attacking midfield';
  if(/midfield|^cm$/.test(position))return 'midfield';
  if(/forward|striker|winger/.test(position))return 'attack';
  return '';
}
function lineupEditor(team){
  const entries=new Map(startingLineup(team).map(entry=>[entry.index,entry]));
  const roster=arr(team.players).map((player,index)=>({player,index,entry:entries.get(index)}))
    .sort((a,b)=>Number(Boolean(b.entry))-Number(Boolean(a.entry)));
  return `<h2>Edit starting XI</h2><form id="editlineup"><div class="lineup-actions">
    <span id="lineup-count" role="status"></span><button type="submit">Save lineup</button>
    <button type="button" class="secondary" data-action="close">Cancel</button></div>
    ${roster.map(({player,index,entry})=>{
      const unit=entry?.unit??(playerUnit(player)||usualUnit(player));
      const flank=entry?.flank??playerFlank(player);
      return `<div class="lineup-player" data-lineup-index="${index}">
        <label class="lineup-toggle"><span>${esc(player.name)}</span><input type="checkbox" name="starter" ${entry?'checked':''}><span class="lineup-state" aria-hidden="true"></span></label>
        <details class="lineup-position" ${entry?'':'hidden'}><summary>Position on pitch</summary>
          <div class="grid"><label>Row<select name="unit"><option value="">Unspecified</option>${formationUnits.map(value=>`<option ${unit===value?'selected':''}>${value}</option>`).join('')}</select></label>
          <label>Side<select name="flank"><option value="">Unspecified</option>${formationFlanks.map(value=>`<option ${flank===value?'selected':''}>${value}</option>`).join('')}</select></label></div>
        </details></div>`;
    }).join('')}</form>`;
}
function updateLineupPicker(form){
  const boxes=[...form.querySelectorAll('[name="starter"]')];
  const count=boxes.filter(box=>box.checked).length;
  form.querySelector('#lineup-count').textContent=`${count} / 11 selected`;
  form.querySelector('button[type="submit"]').disabled=count>11;
  for(const box of boxes){
    box.disabled=count>=11&&!box.checked;
    box.parentElement.querySelector('.lineup-state').textContent=box.checked?'In':'Out';
    box.closest('.lineup-player').querySelector('.lineup-position').hidden=!box.checked;
  }
}
function saveLineup(form){
  const selected=[...form.querySelectorAll('[data-lineup-index]')].filter(row=>row.querySelector('[name="starter"]').checked);
  if(selected.length>11)return;
  teams()[side].lineup=selected.map(row=>({
    index:Number(row.dataset.lineupIndex),
    unit:row.querySelector('[name="unit"]').value,
    flank:row.querySelector('[name="flank"]').value
  }));
  $('#detail').close();
  store(match);
}
function pitch(){
  const formation=String(teams()[side]?.lineupFormation||teams()[side]?.formation||'').trim();
  const midfieldFour=/^3\s*[-–]\s*4\s*[-–]/.test(formation);
  const rows=new Map([...formationUnits,'position unassigned'].map(unit=>[unit,[]]));
  const team=teams()[side];
  for(const {index,unit,flank} of startingLineup(team)){
    const player=players()[index];
    if(!player)continue;
    let row=rows.has(unit)?unit:'position unassigned';
    if(midfieldFour&&row==='defensive midfield')row='midfield';
    rows.get(row).push({player,index,flank:formationFlanks.includes(flank)?flank:''});
  }
  const unassigned=rows.get('position unassigned');
  rows.delete('position unassigned');
  const occupied=[...rows].filter(([,entries])=>entries.length).reverse();
  if(unassigned.length)occupied.push(['position unassigned',unassigned]);
  if(!occupied.length)return '<p class="muted">No formation available.</p>';
  const position=flank=>flank?formationFlanks.indexOf(flank):2;
  const layout=occupied.map(([unit,entries])=>{
    entries.sort((a,b)=>position(a.flank)-position(b.flank));
    return `<div><div class="unit-label">${unit}</div><div class="line">${entries.map(({player,index,flank})=>`<button data-player="${index}"${flank?` title="${flank}"`:''}><span class="shirt">${esc(player.number??'–')}</span>${esc(player.name)}</button>`).join('')}</div></div>`;
  }).join('');
  const uncertain=occupied.some(([,entries])=>entries.length>1&&
    (entries.some(entry=>!entry.flank)||new Set(entries.map(entry=>entry.flank)).size!==entries.length));
  return `<div class="pitch">${layout}</div><small>${uncertain?'Some left-to-right positions are unspecified.':'Left and right are shown from the team’s attacking perspective.'}</small>`;
}
const clubs=clubDivisions.flatMap(([,division,names])=>names.map(name=>({name,division})));
function clubField(name,label,value){
  return `<div class="club-field"><label>${label}<input name="${name}" data-club autocomplete="off" required maxlength="100" value="${esc(value)}"></label><div class="club-options" hidden></div></div>`;
}
function matchingClubs(value){
  const query=value.trim().toLowerCase();
  return query?clubs.filter(({name})=>name.toLowerCase().startsWith(query)):[];
}
function suggestClubs(input){
  const options=input.closest('.club-field').querySelector('.club-options');
  const matches=matchingClubs(input.value).slice(0,12);
  options.innerHTML=matches.map(({name,division})=>`<button type="button" data-club-choice="${esc(name)}">${esc(name)}<small>${esc(division)}</small></button>`).join('');
  options.hidden=!matches.length;
}
function completeClubNames(form){
  for(const input of form.querySelectorAll('[data-club]')){
    const value=input.value.trim();
    const matches=matchingClubs(value);
    const exact=matches.find(({name})=>name.toLowerCase()===value.toLowerCase());
    if(!exact&&matches.length>1){
      const label=input.name==='home'?'home':'away';
      $('#status').textContent=`Choose the full ${label} team name from the suggestions.`;
      input.focus();
      suggestClubs(input);
      return false;
    }
    if(!value){
      $('#status').textContent='Enter both team names.';
      input.focus();
      return false;
    }
    input.value=exact?.name??matches[0]?.name??value;
  }
  $('#status').textContent='';
  return true;
}
function playerFields(player={},index=''){
  const status=player.status||'';
  const statuses=[...new Set([status,'Confirmed starter','Predicted starter','Substitute','Squad'].filter(Boolean))];
  return `<details class="edit-player" data-player-index="${index}" ${index===''?'open':''}><summary>${esc(player.name||'New player')}</summary>
    <label>Name<input name="playerName" value="${esc(player.name)}" required></label>
    <div class="grid"><label>Shirt number<input name="number" inputmode="numeric" value="${esc(player.number)}"></label><label>Position<input name="position" placeholder="Defensive midfielder" value="${esc(player.position)}"></label></div>
    <label>Match status<select name="status"><option value="">Unknown</option>${statuses.map(value=>`<option ${value===status?'selected':''}>${esc(value)}</option>`).join('')}</select></label>
    <label>Formation row<select name="unit"><option value="">None</option>${formationUnits.map(unit=>`<option ${unit===playerUnit(player)?'selected':''}>${unit}</option>`).join('')}</select></label>
    <label>Side of pitch<select name="flank"><option value="unknown">Unspecified</option>${formationFlanks.map(flank=>`<option ${flank===playerFlank(player)?'selected':''}>${flank}</option>`).join('')}</select></label>
    <label>Match role<input name="role" placeholder="Double pivot" value="${esc(player.role)}"></label>
    <button type="button" class="secondary" data-action="removeplayer">Remove player</button></details>`;
}
function saveTeam(form){
  const existing=players();
  teams()[side].players=[...form.querySelectorAll('.edit-player')].map(row=>{
    const value=name=>row.querySelector(`[name="${name}"]`).value.trim();
    const previous=row.dataset.playerIndex===''?{}:existing[Number(row.dataset.playerIndex)];
    return {...previous,name:value('playerName'),number:value('number')||null,position:value('position'),status:value('status'),unit:value('unit'),flank:value('flank'),line:null,role:value('role')};
  });
  teams()[side].lineupStatus='Manually edited';
  $('#detail').close();
  store(match);
}
function dialog(html,showClose=true){$('#detail').innerHTML=html+(showClose?'<button class="secondary" data-action="close">Close</button>':'');$('#detail').showModal()}
function formData(f){return Object.fromEntries(new FormData(f))}
function openManualMatch(form){
  if(!form.reportValidity()||!completeClubNames(form))return;
  const fixture=formData(form);
  const sameValue=(a,b)=>String(a??'').trim().toLowerCase()===String(b??'').trim().toLowerCase();
  const saved=library.find(item=>['home','away','date','competition'].every(field=>sameValue(item[field],fixture[field])));
  tab='Teams';
  side=0;
  store(saved??{
    ...fixture,
    id:crypto.randomUUID?.()||Date.now().toString(),
    status:'Manual / unverified',
    teams:[{name:fixture.home,players:[]},{name:fixture.away,players:[]}],
    sources:[]
  });
  window.scrollTo(0,0);
  const heading=$('#main h2');
  if(heading){
    heading.tabIndex=-1;
    heading.focus({preventScroll:true});
  }
}
document.addEventListener('click',async e=>{let choice=e.target.closest('[data-club-choice]');if(choice){const field=choice.closest('.club-field');const input=field.querySelector('input');input.value=choice.dataset.clubChoice;input.focus();choice.parentElement.hidden=true;return}let b=e.target.closest('[data-tab],[data-side],[data-player],[data-action],[data-open],[data-delete]');if(!b)return;let d=b.dataset;if(d.tab){tab=d.tab;render();return}if(d.side!==undefined){side=+d.side;render();return}if(d.player!==undefined){showPlayer(+d.player);return}if(d.open!==undefined){searchDraft=null;searchError='';match=library[+d.open];side=0;tab='Match';render();return}if(d.delete!==undefined){if(confirm('Remove saved match?')){let m=library.splice(+d.delete,1)[0];if(match?.id===m.id)match=library[0]||null;save('tm-library',library);render()}return}switch(d.action){case 'findtv':await lookupBroadcast();break;
case 'flashscore':{
const form=$('#search');
if(!form.reportValidity()||!completeClubNames(form))break;
const {home,away,date}=formData(form);
const query=new URLSearchParams({q:`site:flashscore.com/match/football "${home}" "${away}" ${date} lineups`});
window.open('https://www.google.com/search?'+query,'_blank','noopener,noreferrer');
break}
case 'manual':openManualMatch($('#search'));break;case 'close':$('#detail').close();break;case 'forgetkey':if(provider==='openai'){openaiKey='';localStorage.removeItem('tm-openai-key')}else{personalKey='';localStorage.removeItem('tm-personal-key')};render();break;case 'logout':session='';save('tm-session','');render();break;case 'importlineup':dialog(screenshotDialog(teams()[side]));break;
case 'editlineup':dialog(lineupEditor(teams()[side]),false);updateLineupPicker($('#editlineup'));break;
case 'editplayers':dialog(`<h2>Edit ${esc(teams()[side].name)}</h2><form id="editplayers"><div id="player-fields">${players().map(playerFields).join('')}</div><button type="button" class="secondary" data-action="addplayer">Add player</button><button>Save team</button></form>`);break;
case 'addplayer':$('#player-fields').insertAdjacentHTML('beforeend',playerFields());$('#player-fields').lastElementChild.querySelector('input').focus();break;
case 'removeplayer':b.closest('.edit-player').remove();break;case 'export':{let a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(library,null,2)],{type:'application/json'}));a.download='todays-match-backup.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);break}case 'adminlist':try{let j=await api('admin/list',{secret:$('#admin').secret.value});$('#adminresult').innerHTML=arr(j.invites).map(i=>`<p>${esc(i.name)} · ${esc(i.revoked?'Revoked':'Active')} · ${esc(i.daily_limit)}/day <button data-action="revoke" data-id="${esc(i.id)}">Revoke</button></p>`).join('')}catch(e){alert(e.message)}break;case 'revoke':try{await api('admin/revoke',{secret:$('#admin').secret.value,id:b.dataset.id});b.parentElement.textContent='Revoked'}catch(e){alert(e.message)}break}});
document.addEventListener('submit',async e=>{e.preventDefault();let f=e.target,d=formData(f);try{if(f.id==='search'){if(!completeClubNames(f))return;d=formData(f);if(mode==='family'&&!session)throw Error('Activate your device in Settings first, or use Manual match.');if(mode==='personal'&&!(provider==='openai'?openaiKey:personalKey))throw Error('Add your selected provider API key in Settings first.');searchDraft=d;searchError='';match=null;side=0;busy=true;render();try{const quick=mode==='personal'&&e.submitter?.value!=='full';
let j=mode==='personal'?await personalResearch(d,quick):await api('research',d);busy=false;
const researched=j.match;
researched.home=d.home;researched.away=d.away;
arr(researched.teams).slice(0,2).forEach((team,index)=>{if(team)team.name=index===0?d.home:d.away});
if(quick&&tab==='Match')tab='Teams';
store(researched)}catch(err){searchError=err.message}finally{busy=false;render()}}else if(f.id==='personal'){mode=d.mode;provider=d.provider;openaiModel=d.openaiModel.trim();if(d.openaiKey.trim())openaiKey=d.openaiKey.trim();save('tm-provider',provider);save('tm-openai-model',openaiModel);save('tm-openai-key',openaiKey);personalModel=d.model.trim();if(d.key.trim())personalKey=d.key.trim();save('tm-mode',mode);save('tm-personal-model',personalModel);save('tm-personal-key',personalKey);render();$('#personalstatus').textContent='Settings saved.'}else if(f.id==='settings'){endpoint=d.endpoint.replace(/\/$/,'');save('tm-endpoint',endpoint);render()}else if(f.id==='login'){let j=await api('activate',d);session=j.token;save('tm-session',session);render();$('#status').textContent='Device activated.'}else if(f.id==='admin'){let j=await api('admin/create',d);$('#adminresult').innerHTML=`<p>Copy this code now (shown once):</p><textarea readonly>${esc(j.code)}</textarea>`}else if(f.id==='live'){match.live=d;store(match)}else if(f.id==='scan-lineup')await scanScreenshot(f);else if(f.id==='review-lineup')saveScreenshotLineup(f);else if(f.id==='editlineup')saveLineup(f);else if(f.id==='editplayers')saveTeam(f)}catch(err){let s=$('#status');if(s)s.textContent=err.message;else alert(err.message)}});
document.addEventListener('input',e=>{
  if(e.target.matches('[data-club]'))suggestClubs(e.target);
});
document.addEventListener('pointerdown',e=>{
  if(e.target.closest('[data-club-choice]'))e.preventDefault();
});
document.addEventListener('focusout',e=>{
  const field=e.target.closest('.club-field');
  if(field&&!field.contains(e.relatedTarget))field.querySelector('.club-options').hidden=true;
});
document.addEventListener('keydown',e=>{
  const field=e.target.closest('.club-field');
  if(!field)return;
  const options=field.querySelector('.club-options');
  if(e.key==='Escape'&&!options.hidden){e.preventDefault();field.querySelector('input').focus();options.hidden=true}
  if(e.key==='ArrowDown'&&e.target.matches('[data-club]')&&!options.hidden){e.preventDefault();options.querySelector('button')?.focus()}
});
document.addEventListener('invalid',e=>{
  const row=e.target.closest('.edit-player');
  if(row)row.open=true;
},true);
document.addEventListener('change',async e=>{if(e.target.matches('#editlineup [name="starter"]'))updateLineupPicker(e.target.form);if(e.target.id==='import'){try{let a=JSON.parse(await e.target.files[0].text());if(!Array.isArray(a)||a.some(m=>!m.id||!m.home||!m.away||!Array.isArray(m.teams)))throw Error('Invalid backup');library=[...a,...library.filter(m=>!a.some(x=>x.id===m.id))].slice(0,30);save('tm-library',library);match=library[0]||null;render()}catch(e){alert(e.message)}}});render();if('serviceWorker' in navigator)navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(()=>{});
