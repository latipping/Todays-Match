'use strict';

let ocrLibrary;
function loadOcr(){
  if(!ocrLibrary){
    ocrLibrary=new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src='https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js';
      script.onload=()=>resolve(window.Tesseract);
      script.onerror=()=>{script.remove();reject(Error('The text reader could not load. Connect to the internet and try again.'))};
      document.head.append(script);
    }).catch(error=>{ocrLibrary=null;throw error});
  }
  return ocrLibrary;
}

function screenshotDialog(team){
  return `<h2>Import lineup screenshot</h2><form id="scan-lineup">
    <label>Screenshot<input type="file" accept="image/*" id="lineup-image" required></label>
    <p class="muted">Choose the full Flashscore lineup screenshot. The image is read on this device.</p>
    <label>Screenshot layout<select name="layout"><option value="both">Both teams on one pitch</option><option value="single">One team only</option></select></label>
    <label id="screenshot-top-team">Team at top of screenshot<select name="topTeam">${teams().map((entry,index)=>`<option value="${index}">${esc(entry.name)}</option>`).join('')}</select></label>
    <canvas id="lineup-preview" hidden></canvas>
    <div id="screenshot-crop" hidden><p class="muted">Importing one team for ${esc(team.name)}.</p><div class="grid"><label>Crop top %<input name="cropTop" disabled type="number" min="0" max="95" value="0" required></label>
    <label>Crop bottom %<input name="cropBottom" disabled type="number" min="5" max="100" value="100" required></label></div>
    <label>This team attacks toward<select name="direction" disabled><option value="up">Top of screenshot</option><option value="down">Bottom of screenshot</option></select></label></div>
    <button type="submit">Read screenshot</button><p id="scan-status" role="status"></p></form>`;
}

async function previewScreenshot(form){
  const file=form.querySelector('#lineup-image').files[0];
  if(!file)return;
  const canvas=form.querySelector('canvas');
  const bounds=()=>form.elements.layout.value==='both'?[0,100]:[Number(form.elements.cropTop.value),Number(form.elements.cropBottom.value)];
  const [top,bottom]=bounds();
  const message=form.querySelector('#scan-status');
  if(top>=bottom){
    canvas.hidden=true;
    message.textContent='Crop bottom must be below crop top.';
    return;
  }
  canvas.hidden=true;
  const url=URL.createObjectURL(file);
  try{
    const picture=new Image();
    picture.src=url;
    await picture.decode();
    if(file!==form.querySelector('#lineup-image').files[0]||
      top!==bounds()[0]||bottom!==bounds()[1])return;
    const scale=Math.min(1800/picture.width,2400/picture.height,2);
    canvas.width=Math.round(picture.width*scale);
    canvas.height=Math.max(1,Math.round(picture.height*(bottom-top)*scale/100));
    const context=canvas.getContext('2d');
    context.fillStyle='#fff';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(picture,0,picture.height*top/100,picture.width,picture.height*(bottom-top)/100,0,0,canvas.width,canvas.height);
    canvas.hidden=false;
    message.textContent='';
  }catch{
    canvas.hidden=true;
    message.textContent='Could not open this image. Try a PNG or JPEG screenshot.';
  }finally{
    URL.revokeObjectURL(url);
  }
}

function pitchLabelRows(blocks){
  const words=arr(blocks).flatMap(block=>arr(block.paragraphs)).flatMap(paragraph=>arr(paragraph.lines)).flatMap(line=>arr(line.words))
    .filter(word=>word.text?.trim()&&word.bbox);
  const formationHeader=words.find(word=>/^formation$/i.test(word.text.trim()));
  const heights=words.map(({bbox})=>bbox.y1-bbox.y0).sort((a,b)=>a-b);
  const height=heights[Math.floor(heights.length/2)]||12;
  const rows=[];
  for(const word of words.filter(word=>!formationHeader||word.bbox.y0>formationHeader.bbox.y1).sort((a,b)=>(a.bbox.y0+a.bbox.y1)-(b.bbox.y0+b.bbox.y1))){
    const y=(word.bbox.y0+word.bbox.y1)/2;
    const row=rows.at(-1);
    if(row&&y-row.y<height*0.85)row.words.push(word);
    else rows.push({y,words:[word]});
  }
  const pitchRows=rows.map(row=>{
    const players=[];
    let label;
    const tokens=row.words.sort((a,b)=>a.bbox.x0-b.bbox.x0)
      .flatMap(word=>word.text.trim().split(/(?<=\p{L})(?=\d)/u).map(text=>({...word,text})));
    for(const word of tokens){
      const token=word.text;
      const start=token.match(/^(\d{1,2})[.)-]?([\p{L}].*)?$/u);
      if(start&&Number(start[1])>0){
        label={number:start[1],parts:start[2]?[start[2]]:[],box:{...word.bbox},right:word.bbox.x1};
        players.push(label);
      }else if(label&&/\p{L}/u.test(token)&&word.bbox.x0-label.right<height*2.4){
        label.parts.push(token);
        label.right=word.bbox.x1;
        label.box.x1=word.bbox.x1;
        label.box.y0=Math.min(label.box.y0,word.bbox.y0);
        label.box.y1=Math.max(label.box.y1,word.bbox.y1);
      }else label=null;
    }
    return {y:row.y,players:players.filter(player=>player.parts.join('').match(/\p{L}.*\p{L}/u))
      .map(player=>({name:player.parts.join(' '),number:player.number,box:player.box}))};
  }).filter(row=>row.players.length);
  return pitchRows;
}
function readPitchLabels(blocks,direction){
  return positionPitchRows(pitchLabelRows(blocks),direction);
}
function positionPitchRows(rows,direction){
  const pitchRows=rows.map(row=>[...row.players]);
  if(direction==='down'){
    pitchRows.reverse();
    for(const row of pitchRows)row.reverse();
  }
  const total=pitchRows.flat().length;
  const complete=total===11&&pitchRows.length>=4&&pitchRows.length<=6&&pitchRows.at(-1)?.length===1;
  const count=pitchRows.length;
  return {
    formation:complete?pitchRows.slice(0,-1).reverse().map(row=>row.length).join('-'):'',
    players:pitchRows.flatMap((row,index)=>row.map((player,slot)=>{
      const sides={1:['centre'],2:['inside left','inside right'],3:['left','centre','right'],4:['left','inside left','inside right','right'],5:formationFlanks};
      let unit='';
      if(complete){
        if(index===count-1)unit='goalkeeper';
        else if(index===count-2)unit='defence';
        else if(index===0)unit='attack';
        else if(count>=5&&index===1)unit='attacking midfield';
        else unit=count>=5&&row.length===2?'defensive midfield':'midfield';
      }
      return {...player,unit,flank:sides[row.length]?.[slot]||''};
    }))
  };
}

function splitPitch(rows){
  let best;
  for(let start=0;start<rows.length;start++){
    if(rows[start].players.length!==1)continue;
    for(let split=start+3;split<=Math.min(start+6,rows.length-3);split++){
      for(let end=split+3;end<=Math.min(split+6,rows.length);end++){
        if(rows[end-1].players.length!==1)continue;
        const top=rows.slice(start,split),bottom=rows.slice(split,end);
        const count=side=>side.reduce((total,row)=>total+row.players.length,0);
        const topCount=count(top),bottomCount=count(bottom);
        if(topCount<6||bottomCount<6||topCount>13||bottomCount>13)continue;
        const gap=rows[split].y-rows[split-1].y;
        const score=-(Math.abs(11-topCount)+Math.abs(11-bottomCount))*10+
          Math.min(3,gap/Math.max(1,(rows[end-1].y-rows[start].y)/(end-start-1)));
        if(!best||score>best.score)best={top,bottom,score};
      }
    }
  }
  return best;
}
async function resolveDuplicateNumbers(worker,canvas,scan){
  const duplicate=scan.players.filter(player=>scan.players.some(other=>other!==player&&other.number===player.number));
  if(!duplicate.length)return;
  await worker.setParameters({tessedit_pageseg_mode:'7',tessedit_char_whitelist:'0123456789'});
  for(const player of duplicate){
    const {x0,y0,y1}=player.box;
    const height=y1-y0;
    const left=Math.max(0,Math.floor(x0-height*0.65));
    const top=Math.max(0,Math.floor(y0-height*0.2));
    const width=Math.min(canvas.width-left,Math.ceil(height*1.9));
    const cropHeight=Math.min(canvas.height-top,Math.ceil(height*1.4));
    const digits=document.createElement('canvas');
    digits.width=width*3+36;
    digits.height=cropHeight*3+36;
    const context=digits.getContext('2d');
    context.fillStyle='#fff';
    context.fillRect(0,0,digits.width,digits.height);
    context.drawImage(canvas,left,top,width,cropHeight,18,18,width*3,cropHeight*3);
    const {data}=await worker.recognize(digits);
    const result=data.text.trim();
    if(/^[1-9]\d?$/.test(result))player.number=result;
  }
}

function screenshotPlayerFields(player,index){
  return `<fieldset class="scan-player">
    <legend><label><input type="checkbox" name="include" ${index<11||!player.name?'checked':''}> Player ${index+1}</label></legend>
    <div class="grid"><label>Number<input name="number" inputmode="numeric" value="${esc(player.number)}" maxlength="2"></label>
    <label>Name<input name="playerName" value="${esc(player.name)}" maxlength="100"></label></div>
    <div class="grid"><label>Row<select name="unit"><option value="">Unspecified</option>${formationUnits.map(unit=>`<option ${unit===player.unit?'selected':''}>${unit}</option>`).join('')}</select></label>
    <label>Side<select name="flank"><option value="">Unspecified</option>${formationFlanks.map(flank=>`<option ${flank===player.flank?'selected':''}>${flank}</option>`).join('')}</select></label></div></fieldset>`;
}
function screenshotReview(scans){
  return `<h2>Review screenshot lineups</h2><form id="review-lineup">
    <p class="muted">Check each team’s names, numbers and positions before saving.</p>
    <div class="lineup-actions"><button type="submit">${scans.length===2?'Save both lineups':'Save lineup'}</button><button type="button" class="secondary" data-action="close">Cancel</button></div>
    <p id="review-status" role="status"></p>
    ${scans.map(({index,scan})=>`<details class="scan-team" data-team="${index}" open><summary>${esc(teams()[index].name)} · ${scan.players.length} found</summary>
      <label>Formation<input name="formation" placeholder="3-4-2-1" value="${esc(scan.formation)}" maxlength="20"></label>
      <div class="scan-players">${scan.players.map(screenshotPlayerFields).join('')}</div>
      <button type="button" class="secondary add-scan-player">Add missed player</button></details>`).join('')}</form>`;
}
document.addEventListener('click',event=>{
  if(!event.target.matches('.add-scan-player'))return;
  const list=event.target.closest('.scan-team').querySelector('.scan-players');
  list.insertAdjacentHTML('beforeend',screenshotPlayerFields({},list.children.length));
  list.lastElementChild.querySelector('[name="playerName"]').focus();
});

async function scanScreenshot(form){
  const canvas=form.querySelector('canvas');
  const status=form.querySelector('#scan-status');
  if(canvas.hidden){status.textContent='Choose a readable screenshot first.';return}
  const controls=[...form.elements].filter(control=>!control.disabled);
  for(const control of controls)control.disabled=true;
  const direction=form.elements.direction.value;
  const both=form.elements.layout.value==='both';
  const topTeam=Number(form.elements.topTeam.value);
  let worker;
  try{
    status.textContent='Loading text reader…';
    const tesseract=await loadOcr();
    if(!form.isConnected||!$('#detail').open)return;
    worker=await tesseract.createWorker('eng',1,{
      workerPath:'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js',
      corePath:'https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0',
      langPath:'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int',
      logger:update=>{if(update.status==='recognizing text')status.textContent=`Reading screenshot… ${Math.round(update.progress*100)}%`}
    });
    await worker.setParameters({tessedit_pageseg_mode:'11'});
    const {data}=await worker.recognize(canvas,{}, {blocks:true});
    if(!form.isConnected||!$('#detail').open)return;
    let scans;
    if(both){
      const split=splitPitch(pitchLabelRows(data.blocks));
      if(!split){
        status.textContent='Could not find both lineups. Check that the full pitch is visible, or choose One team only.';
        return;
      }
      scans=[{index:topTeam,scan:positionPitchRows(split.top,'down')},{index:1-topTeam,scan:positionPitchRows(split.bottom,'up')}];
    }else{
      const scan=readPitchLabels(data.blocks,direction);
      if(!scan.players.length){
        status.textContent='No player labels found. Try a clearer image with shirt numbers and names.';
        return;
      }
      scans=[{index:side,scan}];
    }
    for(const {scan} of scans)await resolveDuplicateNumbers(worker,canvas,scan);
    if(!form.isConnected||!$('#detail').open)return;
    $('#detail').innerHTML=screenshotReview(scans);
    $('#detail').scrollTop=0;
  }catch(error){
    status.textContent=error.message||'Could not read the screenshot.';
  }finally{
    for(const control of controls)control.disabled=false;
    if(worker)await worker.terminate().catch(()=>{});
  }
}

function readReviewedTeam(section,team){
  const rows=[...section.querySelectorAll('.scan-player')].filter(row=>row.querySelector('[name=include]').checked);
  if(!rows.length||rows.length>11)throw Error('Select between 1 and 11 players.');
  const value=(row,name)=>row.querySelector(`[name="${name}"]`).value.trim();
  const players=[...arr(team.players)];
  const key=name=>String(name??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}]/gu,'');
  const lineup=[];
  for(const row of rows){
    const name=value(row,'playerName'),number=value(row,'number');
    if(!key(name))throw Error('Enter a name for each selected player.');
    let index=players.findIndex(player=>key(player.name)===key(name));
    if(index<0){
      const matches=players.flatMap((player,i)=>key(player.name).endsWith(key(name))&&String(player.number)===number?[i]:[]);
      if(matches.length===1)index=matches[0];
    }
    if(index<0)index=players.push({name,number:number||null,status:'Squad'})-1;
    if(lineup.some(entry=>entry.index===index))throw Error('Each player can appear only once.');
    lineup.push({index,unit:value(row,'unit'),flank:value(row,'flank')});
  }
  return {players,lineup,lineupFormation:section.querySelector('[name="formation"]').value.trim()};
}
function saveScreenshotLineup(form){
  const changes=[];
  for(const section of form.querySelectorAll('.scan-team')){
    const team=teams()[Number(section.dataset.team)];
    try{changes.push([team,readReviewedTeam(section,team)])}
    catch(error){
      form.querySelector('#review-status').textContent=team.name+' · '+error.message;
      section.open=true;
      return;
    }
  }
  for(const [team,change] of changes)Object.assign(team,change);
  $('#detail').close();
  store(match);
}

document.addEventListener('change',event=>{
  const form=event.target.closest('#scan-lineup');
  if(!form)return;
  if(event.target.name==='layout'){
    const both=form.elements.layout.value==='both';
    form.querySelector('#screenshot-crop').hidden=both;
    for(const field of ['cropTop','cropBottom','direction'])form.elements[field].disabled=both;
    form.querySelector('#screenshot-top-team').hidden=!both;
  }
  if(['lineup-image','layout','cropTop','cropBottom'].includes(event.target.id||event.target.name))previewScreenshot(form);
});

$('#detail').addEventListener('close',event=>{
  if(!event.target.open&&event.target.querySelector('#scan-lineup,#review-lineup'))event.target.replaceChildren();
});
