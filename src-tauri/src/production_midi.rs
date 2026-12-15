//! Max-free production control. No Ableton API calls, no background MIDI output.
use crate::production_clock::Clock;
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use std::{sync::{Mutex,OnceLock,atomic::{AtomicBool,Ordering}},time::{Duration,Instant}};
#[cfg(target_os="macos")]
use midir::{MidiInput,MidiOutput,Ignore};

const CONTROL: &str = "LumaLive Control";
const FEEDBACK: &str = "LumaLive Feedback";
const CH: u8 = 13; // MIDI channel 14 (zero-based status nibble).
static STARTED: AtomicBool = AtomicBool::new(false);
static STATE: OnceLock<Mutex<Production>> = OnceLock::new();

pub fn enabled() -> bool { std::env::var("LUMA_LIVE_LEGACY_MAX").as_deref()!=Ok("1") }

#[derive(Clone,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
struct Scene { number:u8, name:String, kind:String, #[serde(default)] duration_beats:Option<f64>, #[serde(default)] sections:Vec<String> }
#[derive(Clone,Serialize,Deserialize)]
struct Profile { scenes:Vec<Scene> }
impl Default for Profile {
    fn default()->Self {
        let names=[(1,"Preservice","service"),(2,"Tempo Cue: Introducción / Hineh","tempo"),(3,"Introducción → Hineh Ma Tov","song"),(4,"Tempo Cue: Hineh","tempo"),(5,"Hineh Ma Tov","song"),(6,"Welcome","service"),(7,"Bible Reading","service"),(8,"Tempo Cue: Coritos de Fuego","tempo"),(9,"Coritos de Fuego","song"),(10,"Specials","service"),(11,"Tempo Cue: Thank God I’m Free","tempo"),(12,"Thank God I’m Free","song"),(13,"Tempo Cue: How Great Thou Art","tempo"),(15,"How Great Thou Art","song"),(16,"Offering","service"),(17,"Meet and Greet","service"),(18,"Preaching","service"),(19,"Altar Call","service"),(20,"Aleluya","song")];
        Self { scenes:(1..=20).map(|number| {
            let (name,kind)=names.iter().find(|x|x.0==number).map(|x|(x.1.to_owned(),x.2.to_owned())).unwrap_or((format!("Unassigned scene {number}"),"unused".into()));
            Scene{number,name,kind,duration_beats:None,sections:Vec::new()}
        }).collect() }
    }
}
impl Profile {
    fn validate(&self)->Result<(),String>{
        if self.scenes.len()!=20{return Err("Profile must have exactly 20 scene slots".into())}
        for (i,s) in self.scenes.iter().enumerate(){
            if s.number as usize!=i+1 || s.name.trim().is_empty() || s.name.len()>160 || !matches!(s.kind.as_str(),"song"|"service"|"tempo"|"unused"){return Err("Invalid scene row".into())}
            if s.duration_beats.map(|b|!b.is_finite()||b<=0.0||b>100_000.0).unwrap_or(false)||s.sections.len()>32||s.sections.iter().any(|n|n.trim().is_empty()||n.len()>80){return Err("Invalid song duration or section labels".into())}
        }
        if self.scenes.iter().filter(|s|s.kind=="service" && s.name.trim().eq_ignore_ascii_case("Welcome")).count()!=1{return Err("Exactly one service row named Welcome is required".into())}
        Ok(())
    }
    fn welcome(&self)->Option<u8>{self.scenes.iter().find(|s|s.kind=="service"&&s.name.trim().eq_ignore_ascii_case("Welcome")).map(|s|s.number)}
}
struct Production {
    profile:Profile, armed:bool, feedback_ready:bool,
    selected:Option<u8>, mode:&'static str, last:String, last_sent:Option<Instant>, revision:u64, clock:Clock
}
fn profile_path()->Option<std::path::PathBuf>{
    Some(std::path::PathBuf::from(std::env::var_os("HOME")?).join("Library/Application Support/com.eccreative.lumalive/production-midi.json"))
}
fn load_profile()->Profile{
    profile_path().and_then(|p|std::fs::read(p).ok()).and_then(|b|serde_json::from_slice::<Profile>(&b).ok()).filter(|p|p.validate().is_ok()).unwrap_or_default()
}
fn state()->&'static Mutex<Production>{STATE.get_or_init(||Mutex::new(Production{profile:load_profile(),armed:false,feedback_ready:false,selected:None,mode:"service",last:"Disarmed · verify MIDI mappings first".into(),last_sent:None,revision:0,clock:Clock::new()}))}
fn lock()->Result<std::sync::MutexGuard<'static,Production>,String>{state().lock().map_err(|_|"Production state unavailable".into())}
fn is_port(name:&str,expected:&str)->bool {name==expected || name==format!("IAC Driver {expected}") || name==format!("IAC Driver: {expected}")}
fn scene_note(n:u8)->Result<u8,String>{if (1..=20).contains(&n){Ok(35+n)}else{Err("Scene out of range".into())}}
fn command_notes(action:&str,scene:Option<u8>,profile:&Profile)->Result<Vec<u8>,String>{
    match action {
        "scene"=>{let n=scene.ok_or("Scene required")?;let note=scene_note(n)?;if profile.scenes[(n-1)as usize].kind=="unused"{return Err("Scene is unassigned".into())}Ok(vec![note])},
        "play"=>Ok(vec![60]),"stop"=>Ok(vec![61]),"stop_clips"=>Ok(vec![62]),"click_toggle"=>Ok(vec![63]),
        "welcome"=>Ok(vec![62,scene_note(profile.welcome().ok_or("Welcome mapping missing")?)?]),
        _=>Err("Unsupported production command".into())
    }
}
#[cfg(target_os="macos")]
fn output()->Result<(MidiOutput,midir::MidiOutputPort),String>{
    let out=MidiOutput::new("LumaLive Production").map_err(|e|e.to_string())?;
    let matches:Vec<_>=out.ports().into_iter().filter(|p|out.port_name(p).map(|n|is_port(&n,CONTROL)).unwrap_or(false)).collect();
    if matches.len()!=1{return Err("Expected exactly one IAC output named LumaLive Control".into())}
    Ok((out,matches[0].clone()))
}
#[cfg(target_os="macos")]
fn port_ready()->bool{output().is_ok()}
#[cfg(not(target_os="macos"))]
fn port_ready()->bool{false}
#[cfg(target_os="macos")]
fn send_notes(notes:&[u8])->Result<(),String>{
    let (out,port)=output()?;
    let mut conn=out.connect(&port,"LumaLive Control").map_err(|e|e.to_string())?;
    for &note in notes {
        conn.send(&[0x90|CH,note,127]).map_err(|e|e.to_string())?;
        std::thread::sleep(Duration::from_millis(8));
        conn.send(&[0x80|CH,note,0]).map_err(|e|e.to_string())?;
    }
    Ok(())
}
#[cfg(not(target_os="macos"))]
fn send_notes(_notes:&[u8])->Result<(),String>{Err("Native production MIDI requires macOS".into())}
fn feedback_message(p:&mut Production,msg:&[u8]){
    let now=Instant::now();
    if p.clock.message(msg,now){
        if msg==[0xfc] && p.armed { p.selected=None;p.mode="service";p.last="MIDI transport stopped · service ready".into();p.revision+=1; }
        return;
    }
    if p.armed && p.clock.has_anchor() && msg.len()==3 && msg[0]==(0xb0|CH) {
        if let Some(n)=p.selected { if msg[1]==20+n && msg[2]>0 && msg[2] as usize<=p.profile.scenes[(n-1) as usize].sections.len(){p.clock.section=Some(msg[2] as usize-1);p.revision+=1;} }
        return;
    }
    if !p.armed || msg.len()!=3 || msg[0]!=(0x90|CH) || msg[2]==0{return}
    let note=msg[1];
    if (100..=119).contains(&note) {
        let n=note-99;
        if p.selected==Some(n) && p.profile.scenes[(n-1)as usize].kind=="song" {p.mode="song";p.clock.start_song(now);p.last=format!("Scene {n} start cue received");p.revision+=1;}
    } else if (80..=99).contains(&note){
        let n=note-79;
        if p.selected==Some(n) && p.profile.scenes[(n-1)as usize].kind=="song" && p.mode=="song" {p.mode="service";p.selected=None;p.clock.invalidate("Song ended");p.last=format!("Scene {n} end cue received · service ready");p.revision+=1;}
    }
}
pub fn start_feedback(){
    if !enabled() || STARTED.swap(true,Ordering::SeqCst){return}
    #[cfg(target_os="macos")]
    std::thread::spawn(|| {
        loop {
            let result=(||->Result<(),String>{
                let mut input=MidiInput::new("LumaLive Feedback").map_err(|e|e.to_string())?;
                input.ignore(Ignore::None);
                let matches:Vec<_>=input.ports().into_iter().filter(|p|input.port_name(p).map(|n|is_port(&n,FEEDBACK)).unwrap_or(false)).collect();
                if matches.len()!=1{return Err("Feedback port not found or ambiguous".into())}
                let connection=input.connect(&matches[0],"LumaLive Feedback",|_,msg,_|{if let Ok(mut p)=lock(){feedback_message(&mut p,msg)}},()).map_err(|e|e.to_string())?;
                if let Ok(mut p)=lock(){p.feedback_ready=true;}
                // The connection is held here; no MIDI messages are generated.
                // Reconnect on app restart if the IAC bus is removed.
                let _connection=connection;
                loop {std::thread::park();}
            })();
            if result.is_err(){if let Ok(mut p)=lock(){p.feedback_ready=false;}std::thread::sleep(Duration::from_secs(3));}
        }
    });
}
fn view(p:&Production)->Value{
    let now=Instant::now();
    let scene=p.selected.and_then(|n|p.profile.scenes.get((n-1) as usize)).filter(|s|s.kind=="song");
    let beats=scene.and_then(|_|p.clock.tracked_beats(now));
    let duration=scene.and_then(|s|s.duration_beats);
    let bpm=p.clock.bpm(now);
    let progress=beats.zip(duration).map(|(b,d)|(b/d).clamp(0.0,1.0));
    let remaining=beats.zip(duration).zip(bpm).map(|((b,d),t)|((d-b).max(0.0))*60.0/t);
    let elapsed=scene.and_then(|_|p.clock.elapsed(now));
    let section=beats.and_then(|_|scene).and_then(|s|p.clock.section.and_then(|i|s.sections.get(i)));
    let transport=if p.clock.clock_fresh(now)||p.clock.transport=="stopped"{p.clock.transport}else{"unknown"};
    json!({"armed":p.armed,"feedbackReady":p.feedback_ready,"scenes":p.profile.scenes,"selected":p.selected,"mode":p.mode,"last":p.last,"revision":p.revision,"controlPort":CONTROL,"feedbackPort":FEEDBACK,"channel":14,"midiOnly":true,"tracking":{"bpm":bpm,"clockFresh":p.clock.clock_fresh(now),"transport":transport,"elapsedSeconds":elapsed,"beats":beats,"durationBeats":duration,"progress":progress,"remainingSecondsEstimate":remaining,"section":section,"status":p.clock.status(now)}})
}
pub fn snapshot()->Result<Value,String>{let mut p=lock()?;p.clock.expire(Instant::now());Ok(view(&p))}
pub fn check()->Result<Value,String>{let mut p=lock()?;p.clock.expire(Instant::now());let mut v=view(&p);v["portReady"]=json!(port_ready());Ok(v)}
pub fn request(input:Value)->Result<Value,String>{
    if !enabled(){return Err("Production MIDI mode is disabled".into())}
    let mut p=lock()?;
    let action=input.get("action").and_then(Value::as_str).ok_or("Missing action")?;
    match action {
        "save_profile"=>{
            if p.armed{return Err("Disarm before editing scene mappings".into())}
            let profile:Profile=serde_json::from_value(json!({"scenes":input.get("scenes").ok_or("Scenes required")?})).map_err(|e|e.to_string())?;
            profile.validate()?;
            let path=profile_path().ok_or("Home folder unavailable")?;
            std::fs::create_dir_all(path.parent().ok_or("Profile directory unavailable")?).map_err(|e|e.to_string())?;
            let temp=path.with_extension("tmp");std::fs::write(&temp,serde_json::to_vec_pretty(&profile).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
            std::fs::rename(&temp,&path).map_err(|e|e.to_string())?;
            p.profile=profile;p.selected=None;p.mode="service";p.clock.invalidate("Profile changed");p.last="Profile saved · verify mappings in Ableton".into();
        },
        "arm"=>{
            if input.get("confirmed").and_then(Value::as_bool)!=Some(true){return Err("Confirm that all mappings were checked in this Ableton Set".into())}
            p.profile.validate()?;
            if !port_ready(){return Err("Dedicated control IAC port unavailable".into())}
            p.clock.invalidate("Awaiting song start cue");p.armed=true;p.last="Armed · MIDI delivery is not playback confirmation".into();
        },
        "disarm"=>{p.armed=false;p.selected=None;p.mode="service";p.clock.invalidate("Disarmed");p.last="Disarmed · no MIDI sent".into();},
        "service_view"=>{p.mode="service";p.selected=None;p.clock.invalidate("Service view");p.last="Service view · no MIDI sent".into();},
        "learn"=>{
            if p.armed{return Err("Disarm before MIDI mapping".into())}
            if input.get("confirmed").and_then(Value::as_bool)!=Some(true){return Err("Confirm Ableton MIDI Map mode first".into())}
            let n=input.get("note").and_then(Value::as_u64).ok_or("Note required")?;
            if !((36..=55).contains(&n)||(60..=63).contains(&n)){return Err("Note outside reserved production range".into())}
            send_notes(&[n as u8])?;p.last=format!("Mapping note {n} sent · verify in Ableton");
        },
        _=>{
            if !p.armed{return Err("Production controls are disarmed".into())}
            if p.last_sent.map(|t|t.elapsed()<Duration::from_millis(180)).unwrap_or(false) && action!="welcome" && action!="stop" && action!="stop_clips"{return Err("Duplicate command suppressed".into())}
            let scene=input.get("scene").and_then(Value::as_u64).and_then(|n|u8::try_from(n).ok());
            let notes=command_notes(action,scene,&p.profile)?;
            if let Err(e)=send_notes(&notes){p.armed=false;p.clock.invalidate("MIDI command delivery uncertain");p.last="MIDI delivery uncertain · check Ableton before retrying".into();p.revision+=1;return Err(e)}
            p.last_sent=Some(Instant::now());
            match action{
                "scene"=>{let n=scene.unwrap();p.clock.invalidate("Awaiting song start cue");p.selected=Some(n);p.mode=if p.profile.scenes[(n-1)as usize].kind=="song"{"song"}else{"service"};},
                "welcome"=>{p.selected=p.profile.welcome();p.mode="service";p.clock.invalidate("Welcome selected");},
                "stop"|"stop_clips"=>{p.selected=None;p.mode="service";p.clock.invalidate("Stop command sent");},
                _=>{}
            }
            p.last=match action{"stop_clips"=>"Stop All Clips sent · transport and existing click setting unchanged".into(),"welcome"=>"Stop All Clips + Welcome sent · verify launch in Ableton".into(),"click_toggle"=>"Metronome toggle sent · check Ableton click state".into(),_=>"MIDI command sent · playback unconfirmed".into()};
        }
    }
    p.revision+=1;Ok(view(&p))
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn mapping_isolated(){let p=Profile::default();assert_eq!(scene_note(20).unwrap(),55);assert_eq!(command_notes("welcome",None,&p).unwrap(),vec![62,41]);assert_eq!(command_notes("stop_clips",None,&p).unwrap(),vec![62]);assert!(command_notes("scene",Some(14),&p).is_err());assert!(!is_port("LumaRig Cues",CONTROL));assert!(is_port("IAC Driver LumaLive Control",CONTROL));}
    #[test]fn feedback_scoped(){let mut p=Production{profile:Profile::default(),armed:true,feedback_ready:true,selected:Some(3),mode:"song",last:String::new(),last_sent:None,revision:0,clock:Clock::new()};feedback_message(&mut p,&[0x9c,82,127]);feedback_message(&mut p,&[0x9d,84,127]);feedback_message(&mut p,&[0x9d,82,0]);assert_eq!(p.mode,"song");feedback_message(&mut p,&[0x9d,82,127]);assert_eq!(p.mode,"service");assert!(p.selected.is_none());}
    #[test]fn profile_rejects_duplicate_welcome(){let mut p=Profile::default();p.scenes[0].name="Welcome".into();assert!(p.validate().is_err());}
}
