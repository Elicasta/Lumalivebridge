(()=>{
"use strict";
const $=id=>document.getElementById(id);
const params=new URLSearchParams(location.search);
let token=params.get("token")||localStorage.getItem("lumaProductionToken")||"";
if(params.has("token")){localStorage.setItem("lumaProductionToken",token);history.replaceState(null,"",location.pathname);}
let state=null,busy=false,polling=false,profileSignature="",portReady=null;
const colors={"preservice":"#4435b9","welcome":"#ffc565","bible reading":"#2863ff","specials":"#ff9e2f","offering":"#be4c19","meet and greet":"#ffc565","preaching":"#ff9e2f","altar call":"#be4c19","announcements":"#18bfbd","service ending":"#ffc565"};
function color(name){const n=name.toLowerCase();return colors[Object.keys(colors).find(k=>n.startsWith(k))]||"#777"}
function slug(name){const n=name.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();return /hineh/.test(n)?"hineh":/coritos|levanta tu bandera/.test(n)?"coritos":/alabare|alegria/.test(n)?"alabare":/thank god/.test(n)?"thank-god":/how great thou art|cuan grande/.test(n)?"worship":/aleluya|alleluia|aleluia|hallelujah/.test(n)?"aleluya":null}
async function api(path,body){const r=await fetch(path,{method:body===undefined?"GET":"POST",headers:{"Content-Type":"application/json","X-Luma-Token":token},body:body===undefined?undefined:JSON.stringify(body),cache:"no-store"});const d=await r.json().catch(()=>({}));if(r.status===401){token="";localStorage.removeItem("lumaProductionToken");pair();throw Error("Pair again");}if(!r.ok)throw Error(d.error||"Request failed");return d;}
function pair(){$("pair").hidden=false;$("workspace").hidden=true;}
function show(){$("pair").hidden=true;$("workspace").hidden=false;}
function el(tag,text){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;}
function makeButton(title,fn){const b=el("button",title);b.type="button";b.addEventListener("click",fn);return b;}
function renderProfile(){
 const sig=JSON.stringify(state.scenes);if(sig===profileSignature)return;profileSignature=sig;
 for(const id of ["service","songs","tempo","rows","transportLearn","trackingRows"])$(id).replaceChildren();
 for(const scene of state.scenes){
  const row=el("div");row.className="mapping";row.dataset.number=scene.number;row.append(el("small",String(scene.number).padStart(2,"0")));
  const name=el("input");name.value=scene.name;name.setAttribute("aria-label","Scene "+scene.number+" name");row.append(name);
  const kind=el("select");kind.setAttribute("aria-label","Scene "+scene.number+" type");for(const k of ["song","service","tempo","unused"]){const o=el("option",k);o.value=k;kind.append(o)}kind.value=scene.kind;row.append(kind);
  const learn=makeButton("Note "+(35+scene.number),()=>learnNote(35+scene.number));learn.className="learn";row.append(learn);$("rows").append(row);
  if(scene.kind==="song"){
    const tr=el("div");tr.className="tracking-config";tr.dataset.number=scene.number;tr.append(el("small",String(scene.number).padStart(2,"0")),el("strong",scene.name));
    const beats=el("input");beats.type="number";beats.min="0.01";beats.max="100000";beats.step="any";beats.placeholder="Beats";beats.value=scene.durationBeats??"";beats.setAttribute("aria-label",scene.name+" duration in quarter-note beats");tr.append(beats);
    const sections=el("input");sections.className="sections";sections.placeholder="Optional: Intro | Verse | Chorus";sections.value=(scene.sections||[]).join(" | ");sections.setAttribute("aria-label",scene.name+" section labels");tr.append(sections);$("trackingRows").append(tr);
  }
  if(scene.kind==="unused")continue;
  const b=makeButton("",()=>act("scene",{scene:scene.number}));b.dataset.scene=scene.number;b.dataset.requiresArm="true";
  if(scene.kind==="song"){
    b.className="cover";const art=el("div");art.className="art";art.append(el("strong",scene.name));const s=slug(scene.name);if(s){const img=el("img");img.alt="";img.src="/covers/"+s+".jpg";img.onerror=()=>img.remove();art.append(img)}const footer=el("div");footer.className="footer";footer.append(el("strong",scene.name),el("small","Scene "+scene.number));b.append(art,footer);$("songs").append(b);
  }else{b.className="cue";b.style.setProperty("--cue",color(scene.name));b.append(el("small","SCENE "+String(scene.number).padStart(2,"0")),el("strong",scene.name));$(scene.kind==="tempo"?"tempo":"service").append(b);}
 }
 for(const [label,note] of [["Play",60],["Stop",61],["Stop All Clips",62],["Metronome",63]]){const b=makeButton(label+" · "+note,()=>learnNote(note));b.className="learn";$("transportLearn").append(b)}
}
function timeText(value){if(!Number.isFinite(value)||value<0)return "—";const s=Math.floor(value);return Math.floor(s/60)+":"+String(s%60).padStart(2,"0")}
function renderTracking(){
  const t=state?.tracking||{};const song=state?.mode==="song";const fresh=t.clockFresh===true;const known=Number.isFinite(t.beats)&&fresh;const progress=known&&Number.isFinite(t.progress);
  $("now").classList.toggle("song-tracking-active",song);$("nowEyebrow").textContent=song?(known?"SONG MODE · TRACKING":"SONG MODE · SELECTED"):"SERVICE MODE";
  $("liveBpm").textContent=fresh&&Number.isFinite(t.bpm)?String(t.bpm):"—";
  const transport=t.transport==="stopped"?"Stopped":fresh&&t.transport==="running"?"Transport running":fresh?"Clock received · transport unknown":"MIDI clock unavailable";
  $("nowDetail").textContent=transport+(song&&!known?" · awaiting verified start cue":"");
  $("trackingPanel").hidden=!song;$("songProgress").hidden=!progress;$("songProgress").value=progress?Math.max(0,Math.min(1,t.progress)):0;
  $("elapsedTime").textContent=known?timeText(t.elapsedSeconds):"—";$("beatPosition").textContent=known?(Number.isFinite(t.durationBeats)?Math.floor(t.beats)+"/"+t.durationBeats:Math.floor(t.beats)+" beats"):"—";$("remainingTime").textContent=known?timeText(t.remainingSecondsEstimate):"—";
  $("sectionLine").hidden=!known||!t.section;$("sectionLine").textContent=known&&t.section?"SECTION · "+t.section:"";
  $("trackingStatus").textContent=known?(Number.isFinite(t.durationBeats)?(t.progress>=1?"Planned duration reached · waiting for end cue":"Clock-tracked · remaining time estimated at current BPM"):"Tracking · add verified duration to enable progress"):(t.status||"Awaiting MIDI feedback");
}
function render(){
 if(!state)return;renderProfile();$("armStatus").textContent=state.armed?"ARMED · MIDI ONLY":"DISARMED";$("armStatus").className=state.armed?"armed":"warn";$("status").textContent=state.last+(portReady===null?"":portReady?" · Control port found":" · Control port unavailable");$("feedback").textContent=state.feedbackReady?"Feedback input opened · requires programmed end cues":"Feedback input not open · manual return available";
 const scene=state.scenes.find(s=>s.number===state.selected);$("nowTitle").textContent=state.mode==="song"&&scene?scene.name:"Service ready";renderTracking();
 document.querySelectorAll("[data-scene]").forEach(b=>{b.classList.toggle("selected",Number(b.dataset.scene)===state.selected);b.disabled=busy||!state.armed});
 document.querySelectorAll("[data-action]").forEach(b=>{b.disabled=busy||(!state.armed&&!["disarm","service_view"].includes(b.dataset.action))});
 document.querySelectorAll(".mapping input,.mapping select,.tracking-config input,.learn,#save,#saveTracking,#verified").forEach(b=>b.disabled=busy||state.armed);
 const songs=state.scenes.filter(s=>s.kind==="song");const at=songs.findIndex(s=>s.number===state.selected);$("previousSong").disabled=busy||!state.armed||at<=0;$("nextSong").disabled=busy||!state.armed||!songs.length||at>=songs.length-1;
 $("arm").disabled=busy||state.armed||!$("verified").checked;
}
async function refresh(check=false){if(polling||busy)return;polling=true;try{const next=await api(check?"/api/production/check":"/api/production/state");if(busy)return;if(check)portReady=next.portReady;if(!state||next.revision>=state.revision)state=next;show();render();}catch(e){if(token){$("error").textContent=e.message;state=null;document.querySelectorAll("#workspace button").forEach(b=>{if(b.id!=="check")b.disabled=true});$("armStatus").textContent="MAC OFFLINE";$("liveBpm").textContent="—";$("trackingPanel").hidden=true;$("nowDetail").textContent="Mac unavailable · playback state unknown";}}finally{polling=false;}}
async function act(action,extra={}){if(busy)return;busy=true;render();$("error").textContent="";try{state=await api("/api/production/action",{action,...extra});if(action==="disarm"||action==="save_profile")$("verified").checked=false;render();}catch(e){$("error").textContent=e.message+" · Check Ableton before retrying.";state=null;}finally{busy=false;render();if(!state)refresh(true);}}
function learnNote(note){if(!confirm("Ableton MIDI Map mode is on and the intended control is selected? Send MIDI note "+note+" on channel 14?"))return;act("learn",{note,confirmed:true});}
function saveProfile(){if(!state||state.armed||busy)return;const tracked=new Map([...$("trackingRows").children].map(row=>{const [beats,sections]=row.querySelectorAll("input");return [Number(row.dataset.number),{durationBeats:beats.value.trim()===""?null:Number(beats.value),sections:sections.value.split("|").map(s=>s.trim()).filter(Boolean)}]}));const scenes=[...$("rows").children].map(row=>{const number=Number(row.dataset.number),kind=row.querySelector("select").value;return {number,name:row.querySelector("input").value.trim(),kind,...(kind==="song"?(tracked.get(number)||{durationBeats:null,sections:[]}):{durationBeats:null,sections:[]})}});if(scenes.some(s=>s.durationBeats!==null&&(!Number.isFinite(s.durationBeats)||s.durationBeats<=0||s.durationBeats>100000))){$("error").textContent="Song durations must be positive quarter-note beats.";return;}act("save_profile",{scenes});}
$("save").onclick=saveProfile;$("saveTracking").onclick=saveProfile;
function adjacent(direction){if(!state?.armed||busy)return;const songs=state.scenes.filter(s=>s.kind==="song");const i=songs.findIndex(s=>s.number===state.selected);const song=songs[i+direction];if(song)act("scene",{scene:song.number});}
$("previousSong").onclick=()=>adjacent(-1);$("nextSong").onclick=()=>adjacent(1);
$("verified").onchange=render;$("arm").onclick=()=>act("arm",{confirmed:$("verified").checked});$("check").onclick=()=>refresh(true);
document.querySelectorAll("[data-action]").forEach(b=>b.onclick=()=>act(b.dataset.action));
$("connect").onclick=async()=>{try{const d=await api("/api/pair",{code:$("code").value,deviceName:"Production remote"});token=d.token;localStorage.setItem("lumaProductionToken",token);show();refresh(true);}catch(e){$("pairError").textContent=e.message;}};
if(token){show();refresh(true)}else pair();
// Only local in-memory state, not LiveAPI or CoreMIDI enumeration.
setInterval(()=>{if(token&&!document.hidden)refresh()},500);
})();
