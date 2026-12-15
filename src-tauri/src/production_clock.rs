//! Receive-only MIDI clock tracking. Never sends transport or automation.
use std::{collections::VecDeque,time::{Duration,Instant}};
const PPQN:f64=24.0;
const GAP:Duration=Duration::from_millis(750);
#[derive(Default)]
pub struct Clock {
    last_tick:Option<Instant>, intervals:VecDeque<f64>,
    pub transport:&'static str, anchor:Option<Instant>, ticks:u64,
    pub section:Option<usize>, pub reason:&'static str,
}
impl Clock {
    pub fn new()->Self{Self{transport:"unknown",reason:"Awaiting song start cue",..Self::default()}}
    pub fn invalidate(&mut self,why:&'static str){self.anchor=None;self.ticks=0;self.section=None;self.reason=why;}
    pub fn start_song(&mut self,now:Instant){
        if self.anchor.map(|a|now.saturating_duration_since(a)<Duration::from_millis(250)).unwrap_or(false){return}
        self.anchor=Some(now);self.ticks=0;self.section=None;
        self.transport="running";self.reason="Start cue received";
    }
    pub fn has_anchor(&self)->bool{self.anchor.is_some()}
    pub fn message(&mut self,msg:&[u8],now:Instant)->bool{
        match msg {
            [0xf8]=>{
                if let Some(a)=self.anchor {
                    let no_tick_since_start=self.last_tick.map(|last|last<a).unwrap_or(true);
                    if no_tick_since_start && now.saturating_duration_since(a)>GAP {self.invalidate("Start cue received without clock · fresh start cue needed");}
                }
                if let Some(last)=self.last_tick{
                    let delta=now.saturating_duration_since(last);
                    if delta>GAP{
                        self.intervals.clear();
                        // A missing clock interval cannot be reconstructed reliably.
                        if self.anchor.map(|a|a<=last).unwrap_or(false){self.invalidate("Clock interrupted · fresh start cue needed");}
                    }else if !delta.is_zero(){
                        self.intervals.push_back(delta.as_secs_f64());
                        if self.intervals.len()>24{self.intervals.pop_front();}
                    }
                }
                self.last_tick=Some(now);
                if self.anchor.is_some() && self.transport=="running"{self.ticks=self.ticks.saturating_add(1);}
                true
            },
            [0xfa]=>{self.transport="running";self.invalidate("Transport started · awaiting song start cue");true},
            [0xfb]=>{self.transport="running";self.invalidate("Transport continued · fresh start cue needed");true},
            [0xfc]=>{self.transport="stopped";self.invalidate("Transport stopped");true},
            [0xf2,_,_]=>{self.invalidate("Song position changed · fresh start cue needed");true},
            _=>false
        }
    }
    pub fn clock_fresh(&self,now:Instant)->bool{self.last_tick.map(|t|now.saturating_duration_since(t)<=GAP).unwrap_or(false)}
    pub fn bpm(&self,now:Instant)->Option<f64>{
        if !self.clock_fresh(now)||self.intervals.len()<6{return None}
        let total:f64=self.intervals.iter().sum();
        let bpm=60.0*self.intervals.len() as f64/(PPQN*total);
        if bpm.is_finite()&&(20.0..=999.0).contains(&bpm){Some((bpm*10.0).round()/10.0)}else{None}
    }
    pub fn tracked_beats(&self,now:Instant)->Option<f64>{
        let a=self.anchor?;
        if self.transport!="running"||!self.clock_fresh(now)||self.last_tick?<a||self.ticks==0{return None}
        Some(self.ticks as f64/PPQN)
    }
    pub fn elapsed(&self,now:Instant)->Option<f64>{self.tracked_beats(now)?;Some(self.last_tick?.saturating_duration_since(self.anchor?).as_secs_f64())}
    pub fn status(&self,now:Instant)->&'static str{
        if self.anchor.is_some()&&!self.clock_fresh(now){"Clock unavailable · tracking hidden"}
        else if self.anchor.is_some()&&self.tracked_beats(now).is_some(){"Tracking from start cue"}
        else{self.reason}
    }
    pub fn expire(&mut self,now:Instant){
        if let Some(a)=self.anchor {
            let last=self.last_tick.filter(|t|*t>=a).unwrap_or(a);
            if now.saturating_duration_since(last)>GAP{self.invalidate("Clock interrupted · fresh start cue needed");}
        }
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    fn tick(c:&mut Clock,t:Instant,n:u32,step:u64){for i in 1..=n{c.message(&[0xf8],t+Duration::from_micros(step*i as u64));}}
    #[test]fn tracks_only_after_cue_and_reads_120_bpm(){
        let t=Instant::now();let mut c=Clock::new();
        c.message(&[0xfa],t);tick(&mut c,t,24,20833);
        let now=t+Duration::from_millis(500);assert_eq!(c.bpm(now),Some(120.0));assert!(c.tracked_beats(now).is_none());
        c.start_song(now);tick(&mut c,now,48,20833);let end=now+Duration::from_secs(1);
        assert_eq!(c.tracked_beats(end),Some(2.0));assert!((c.elapsed(end).unwrap()-1.0).abs()<0.001);
    }
    #[test]fn dropout_does_not_resume_with_false_position(){
        let t=Instant::now();let mut c=Clock::new();c.start_song(t);tick(&mut c,t,24,20833);
        let later=t+Duration::from_secs(3);assert!(c.tracked_beats(later).is_none());assert!(c.bpm(later).is_none());
        c.message(&[0xf8],later);tick(&mut c,later,24,20833);assert!(!c.has_anchor());assert!(c.tracked_beats(later+Duration::from_millis(500)).is_none());
    }
    #[test]fn late_first_tick_never_invents_position(){let t=Instant::now();let mut c=Clock::new();c.start_song(t);let late=t+Duration::from_secs(2);c.message(&[0xf8],late);assert!(!c.has_anchor());assert!(c.tracked_beats(late).is_none());}
    #[test]fn stop_seek_continue_require_new_anchor(){
        let t=Instant::now();let mut c=Clock::new();
        for msg in [&[0xfc][..],&[0xf2,0,0][..],&[0xfb][..],&[0xfa][..]]{
            c.start_song(t);tick(&mut c,t,24,20833);
            c.message(msg,t+Duration::from_millis(600));assert!(!c.has_anchor());assert!(c.elapsed(t+Duration::from_millis(600)).is_none());
        }
    }
    #[test]fn tempo_changes_without_resetting_beat_count(){
        let t=Instant::now();let mut c=Clock::new();c.start_song(t);tick(&mut c,t,24,20833);
        let next=t+Duration::from_micros(24*20833);tick(&mut c,next,48,25000);
        let end=next+Duration::from_millis(1200);assert_eq!(c.bpm(end),Some(100.0));assert_eq!(c.tracked_beats(end),Some(3.0));
    }
}
