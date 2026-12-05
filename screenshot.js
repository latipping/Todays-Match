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
  return `<h2>Import ${esc(team.name)} lineup</h2><form id="scan-lineup">
    <label>Screenshot<input type="file" accept="image/*" id="lineup-image" required></label>
    <p class="muted">Crop to one team’s pitch, excluding headers and benches. The image is read on this device.</p>
    <canvas id="lineup-preview" hidden></canvas>
    <div class="grid"><label>Crop top %<input name="cropTop" type="number" min="0" max="95" value="0" required></label>
    <label>Crop bottom %<input name="cropBottom" type="number" min="5" max="100" value="100" required></label></div>
    <label>This team attacks toward<select name="direction"><option value="up">Top of screenshot</option><option value="down">Bottom of screenshot</option></select></label>
    <button type="submit">Read screenshot</button><p id="scan-status" role="status"></p></form>`;
}

async function previewScreenshot(form){
  const file=form.querySelector('#lineup-image').files[0];
  if(!file)return;
  const canvas=form.querySelector('canvas');
  const top=Number(form.elements.cropTop.value);
  const bottom=Number(form.elements.cropBottom.value);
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
      top!==Number(form.elements.cropTop.value)||bottom!==Number(form.elements.cropBottom.value))return;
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

function readPitchLabels(blocks,direction){
  const words=arr(blocks).flatMap(block=>arr(block.paragraphs)).flatMap(paragraph=>arr(paragraph.lines)).flatMap(line=>arr(line.words))
    .filter(word=>word.text?.trim()&&word.bbox);
  const heights=words.map(({bbox})=>bbox.y1-bbox.y0).sort((a,b)=>a-b);
  const height=heights[Math.floor(heights.length/2)]||12;
  const rows=[];
  for(const word of words.sort((a,b)=>(a.bbox.y0+a.bbox.y1)-(b.bbox.y0+b.bbox.y1))){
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
        label={number:start[1],parts:start[2]?[start[2]]:[],right:word.bbox.x1};
        players.push(label);
      }else if(label&&/\p{L}/u.test(token)&&word.bbox.x0-label.right<height*2.4){
        label.parts.push(token);
        label.right=word.bbox.x1;
      }else label=null;
    }
    return players.filter(player=>player.parts.length).map(player=>({name:player.parts.join(' '),number:player.number}));
  }).filter(row=>row.length);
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

function screenshotPlayerFields(player,index){
  return `<fieldset class="scan-player">
    <legend><label><input type="checkbox" name="include" ${index<11||!player.name?'checked':''}> Player ${index+1}</label></legend>
    <div class="grid"><label>Number<input name="number" inputmode="numeric" value="${esc(player.number)}" maxlength="2"></label>
    <label>Name<input name="playerName" value="${esc(player.name)}" maxlength="100"></label></div>
    <div class="grid"><label>Row<select name="unit"><option value="">Unspecified</option>${formationUnits.map(unit=>`<option ${unit===player.unit?'selected':''}>${unit}</option>`).join('')}</select></label>
    <label>Side<select name="flank"><option value="">Unspecified</option>${formationFlanks.map(flank=>`<option ${flank===player.flank?'selected':''}>${flank}</option>`).join('')}</select></label></div></fieldset>`;
}
function screenshotReview(scan){
  return `<h2>Review screenshot lineup</h2><form id="review-lineup">
    <p class="muted">Correct names and slots before saving. Switch off any unreadable or extra entries.</p>
    <label>Formation<input name="formation" placeholder="3-4-2-1" value="${esc(scan.formation)}" maxlength="20"></label>
    <div class="lineup-actions"><button type="submit">Save lineup</button><button type="button" class="secondary" data-action="close">Cancel</button></div>
    <p id="review-status" role="status"></p>
    <div id="scan-players">${scan.players.map(screenshotPlayerFields).join('')}</div>
    <button type="button" class="secondary" id="add-scan-player">Add missed player</button></form>`;
}
document.addEventListener('click',event=>{
  if(event.target.id!=='add-scan-player')return;
  const list=$('#scan-players');
  list.insertAdjacentHTML('beforeend',screenshotPlayerFields({},list.children.length));
  list.lastElementChild.querySelector('[name="playerName"]').focus();
});

async function scanScreenshot(form){
  const canvas=form.querySelector('canvas');
  const status=form.querySelector('#scan-status');
  if(canvas.hidden){status.textContent='Choose a readable image and crop first.';return}
  const button=form.querySelector('button');
  button.disabled=true;
  const direction=form.elements.direction.value;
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
    const scan=readPitchLabels(data.blocks,direction);
    if(!scan.players.length){
      status.textContent='No player labels found. Try a clearer crop with shirt numbers and names.';
      return;
    }
    $('#detail').innerHTML=screenshotReview(scan);
    $('#detail').scrollTop=0;
  }catch(error){
    status.textContent=error.message||'Could not read the screenshot.';
  }finally{
    button.disabled=false;
    if(worker)await worker.terminate().catch(()=>{});
  }
}

function saveScreenshotLineup(form){
  const team=teams()[side];
  const rows=[...form.querySelectorAll('.scan-player')].filter(row=>row.querySelector('[name=include]').checked);
  const status=form.querySelector('#review-status');
  if(!rows.length||rows.length>11){status.textContent='Select between 1 and 11 players.';return}
  const value=(row,name)=>row.querySelector(`[name="${name}"]`).value.trim();
  const players=[...arr(team.players)];
  const key=name=>String(name??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}]/gu,'');
  const lineup=[];
  for(const row of rows){
    const name=value(row,'playerName'),number=value(row,'number');
    if(!key(name)){status.textContent='Enter a name for each selected player.';return}
    let index=players.findIndex(player=>key(player.name)===key(name));
    if(index<0){
      const matches=players.flatMap((player,i)=>key(player.name).endsWith(key(name))&&String(player.number)===number?[i]:[]);
      if(matches.length===1)index=matches[0];
    }
    if(index<0)index=players.push({name,number:number||null,status:'Squad'})-1;
    if(lineup.some(entry=>entry.index===index)){status.textContent='Each player can appear only once.';return}
    lineup.push({index,unit:value(row,'unit'),flank:value(row,'flank')});
  }
  team.players=players;
  team.lineup=lineup;
  team.lineupFormation=form.elements.formation.value.trim();
  $('#detail').close();
  store(match);
}

document.addEventListener('change',event=>{
  const form=event.target.closest('#scan-lineup');
  if(form&&event.target.name!=='direction')previewScreenshot(form);
});

$('#detail').addEventListener('close',event=>{
  if(!event.target.open&&event.target.querySelector('#scan-lineup,#review-lineup'))event.target.replaceChildren();
});
