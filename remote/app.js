(() => {
  "use strict";

  const params = new URLSearchParams(location.search);
  const incoming = params.get("token");
  if (incoming) {
    localStorage.setItem("lumaLiveToken", incoming);
    try { history.replaceState({}, "", location.pathname); } catch (_) {}
  }
  let token = incoming || localStorage.getItem("lumaLiveToken") || "";

  const $ = (id) => document.getElementById(id);
  const state = {
    live: {},
    songs: [],
    setlists: [],
    activeSetlistId: null,
    arrangement: null,
    pendingCommandText: null,
    sectionSignature: "",
    mixerSignature: "",
    buskSignature: "",
    performSceneSignature: "",
    serviceSignature: "",
    songCoverSignature: "",
    macOnline: false,
    performance: null,
    pollInFlight: false,
    controlGeneration: 0,
    nativeSession: null
  };
  const volumeTimers = new Map();

  // NATIVE_SESSION_START
function serviceCueColor(name) {
  // AD2026-Performance-Pads-v2.1-True-Red.json, Service/Specials/Preaching banks.
  const colors={"preservice":"#4435b9","welcome":"#ffc565","bible reading":"#2863ff","specials":"#ff9e2f","offering":"#be4c19","meet and greet":"#ffc565","preaching":"#ff9e2f","altar call":"#be4c19","announcements":"#18bfbd","service ending":"#ffc565"};
  const normalized=String(name||"").trim().toLowerCase().replace(/^pre-service\b/,"preservice");
  const match=Object.keys(colors).find(key=>normalized===key||normalized.startsWith(key+" ")||normalized.startsWith(key+"(")||normalized.startsWith(key+" ·"));
  return match?colors[match]:null;
}
function welcomeTarget(scenes) {
  const matches=(Array.isArray(scenes)?scenes:[]).filter(s=>String(s.name||"").trim().toLowerCase()==="welcome");
  return matches.length===1?matches[0]:null;
}
function coverSlug(title) {
  const name=String(title||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
  if (/hineh/.test(name)) return "hineh";
  if (/coritos|levanta tu bandera/.test(name)) return "coritos";
  if (/alabare|alegria/.test(name)) return "alabare";
  if (/thank god/.test(name)) return "thank-god";
  if (/how great thou art|worship time|cuan grande/.test(name)) return "worship";
  if (/\b(?:aleluya|alleluia|aleluia|hallelujah)\b/.test(name)) return "aleluya";
  return null;
}
function isAleluyaScene(scene) {
  return coverSlug(scene?.name)==="aleluya";
}
function discoverSessionSongs(live) {
  const scenes = Array.isArray(live?.scenes) ? live.scenes : [];
  const aleluya20 = scenes.find(s=>s.index===19 && isAleluyaScene(s));
  const service = /^(preservice|pre-service|welcome|bible reading|scripture|specials|offering|meet and greet|preaching|altar call|announcements|prayer|service|intermission|break|dismissal)(?:\b|$)/i;
  return scenes.filter(s => Number.isInteger(s.index) && typeof s.name==="string" && !/^\s*(tempo cue|bpm cue)\s*:/i.test(s.name) && !service.test(s.name.trim()) && (!aleluya20 || !isAleluyaScene(s) || s.index===19) && (/\((?:[A-G][#b]?(?:m|maj|min)?)(?:\s*[·,]\s*\d+(?:\.\d+)?\s*BPM)?\)\s*$/i.test(s.name) || /^(introducci[oó]n|hineh ma tov|coritos de fuego|thank god i['’]m free|how great thou art|hallelujah|aleluya|alleluia|aleluia|alabar[eé]|alegr[ií]a)\b/i.test(s.name.trim()) || !!coverSlug(s.name))).map(s=>{
    const keyMatch=s.name.match(/\(([A-G][#b]?(?:m|maj|min)?)(?:\s*[·,]\s*\d+(?:\.\d+)?\s*BPM)?\)\s*$/i);
    const bpm=s.tempoEnabled && Number(s.tempo)>0 ? Number(s.tempo) : null;
    return {instanceId:"session:"+s.index+":"+s.name,sceneIndex:s.index,sceneName:s.name,title:s.name.replace(/\s+\((?:[A-G][#b]?(?:m|maj|min)?)(?:\s*[·,]\s*\d+(?:\.\d+)?\s*BPM)?\)\s*$/i,"").replace(/\s+\(standalone\)\s*$/i,""),key:keyMatch?keyMatch[1]:"",bpm};
  });
}
function reduceNativeSession(old,live,songs) {
  const base=old||{mode:"service",selected:null,observed:null,misses:0,completed:[],reason:"Ready"};
  if (!live?.bridgeConnected || typeof live.isPlaying!=="boolean" || !Array.isArray(live.tracks)) return {...base,mode:"service",observed:null,misses:0,reason:"Waiting for live state"};
  const known=new Set(songs.map(s=>s.instanceId));
  const clean={...base,completed:base.completed.filter(id=>known.has(id)),selected:known.has(base.selected)?base.selected:null};
  if (!live.isPlaying) return {...clean,mode:"service",observed:null,misses:0,reason:base.observed?"Transport stopped · service not advanced":clean.reason==="Waiting for live state"?"Ready":clean.reason};
  // Ignore the retained slot selection of a stopped transport, and prefer a
  // unique actively playing song scene rather than the first track's slot.
  const counts=songs.map(s=>({id:s.instanceId,n:live.tracks.filter(t=>t.playingSlotIndex===s.sceneIndex).length})).filter(s=>s.n>0).sort((a,b)=>b.n-a.n);
  const active=counts.length && (counts.length===1 || counts[0].n>counts[1].n) ? counts[0].id : null;
  if(active){
    return {...clean,mode:clean.manualService&&clean.selected===active?"service":"song",selected:active,observed:active,misses:0,completed:clean.completed.filter(id=>id!==active),reason:"Playing"};
  }
  if(clean.observed){
    const misses=clean.misses+1;
    if(misses<2) return {...clean,misses};
    // Clip activity ended while transport runs. Return to service; no next
    // scene is fired, and no completion is asserted after an explicit stop.
    return {...clean,mode:"service",observed:null,misses:0,manualService:false,completed:[...new Set([...clean.completed,clean.observed])],reason:"Song clips ended · service ready"};
  }
  return {...clean,mode:"service",reason:"Service ready"};
}
  // NATIVE_SESSION_END

  function nativeSongs() { return state.arrangement ? [] : discoverSessionSongs(state.live); }
  function nativeMode() { return !state.arrangement; }
  function coverSongs() { return state.arrangement?.songs || nativeSongs(); }
  function nativeSelection() { return nativeSongs().find(song => song.instanceId === state.nativeSession?.selected) || null; }

  // PERFORMANCE_REDUCER_START
function reducePerformance(previous, live, arrangement, now) {
  const blank = {mode:"service",sample:null,completed:[],manual:null,reason:"Ready"};
  const old = previous || blank;
  const id = arrangement && arrangement.setlistId;
  const base = old.setlistId === id ? old : {...blank,setlistId:id};
  const songs = arrangement && Array.isArray(arrangement.songs) ? arrangement.songs : [];
  if (!live || !live.bridgeConnected || !Number.isFinite(live.currentSongTime) || typeof live.isPlaying !== "boolean" || !id || (live.activeSetlistId && live.activeSetlistId !== id)) {
    return {...base,sample:null,reason:"Waiting for live state"};
  }
  const beat = live.currentSongTime;
  const playing = live.isPlaying;
  const current = [...songs].reverse().find(s => beat >= s.startBeat && beat < s.endBeat);
  const prior = base.sample;
  const nextSample = {beat,playing,id:current ? current.instanceId : null,now,bpm:Number(live.tempo)||120};
  let result = {...base,sample:nextSample};
  // Session launches are explicitly selected by the operator, not inferred from Arrangement time.
  if (base.manual === "session") return {...result,mode:"service",reason:playing?"Session scene playing":"Service ready"};
  const last = prior && songs.find(s => s.instanceId === prior.id);
  const transition = last && (arrangement.transitions || []).find(t => t.fromInstanceId === last.instanceId);
  const elapsed = prior ? (now-prior.now)/1000 : 0;
  const allowance = prior ? Math.max(1,Math.max(prior.bpm,nextSample.bpm)*Math.max(0,elapsed)/60+0.75) : 0;
  const continuous = prior && elapsed >= 0 && elapsed <= 3 && beat >= prior.beat && beat-prior.beat <= allowance;
  // Hold can park at the next start, skipping the silent guard bar.
  const parkedHold = !!(last && transition && transition.mode==="hold" && !playing && Number.isFinite(transition.nextStartBeat) && Math.abs(beat-transition.nextStartBeat)<0.05 && last.endBeat-prior.beat<=allowance && elapsed>=0 && elapsed<=3);
  const crossed = !!(prior && prior.playing && last && prior.beat<last.endBeat && beat>=last.endBeat && (continuous||parkedHold) && (!transition||transition.mode!=="vamp"));
  if(crossed) {
    result.completed = [...new Set([...base.completed,last.instanceId])];
    result.manual = null;
    result.reason = last.title + " complete";
    // Hold/end and silent gaps return to the service; continuous songs stay in Song Mode.
    if(!playing || !current || (transition && ["hold","end"].includes(transition.mode))) {
      return {...result,mode:"service"};
    }
  }
  if (playing && current) {
    const newPerformance = !prior || !prior.playing || prior.id!==current.instanceId;
    if (newPerformance) {
      result.completed = result.completed.filter(id=>id!==current.instanceId);
      result.manual = null;
    }
    if (result.manual!=="service") {
      result.mode="song";
      result.reason="Playing";
    }
  } else if (playing && !current) {
    result.mode="service";
    result.reason=crossed ? result.reason : "Between songs";
  } else if (prior && prior.playing && !crossed) {
    result.reason="Stopped · service not advanced";
  }
  return result;
}
  // PERFORMANCE_REDUCER_END

  function resetPerformanceSample() {
    state.controlGeneration++;
    if (state.performance) state.performance = {...state.performance,sample:null};
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showError(message) {
    $("error").textContent = message || "";
    $("error").hidden = !message;
  }

  function showNotice(message) {
    $("notice").textContent = message || "";
    $("notice").hidden = !message;
    if (message) {
      clearTimeout(showNotice.timer);
      showNotice.timer = setTimeout(() => $("notice").hidden = true, 2400);
    }
  }

  function setStatus(macOnline, bridgeOnline) {
    state.macOnline = macOnline;
    if (!macOnline || !bridgeOnline) state.live = {...state.live,bridgeConnected:false};
    if ((!macOnline || !bridgeOnline) && state.nativeSession) state.nativeSession = reduceNativeSession(state.nativeSession,null,nativeSongs());
    if ((!macOnline || !bridgeOnline) && state.performance) state.performance = {...state.performance,sample:null,reason:"Waiting for live state"};
    if (!macOnline || !bridgeOnline) document.querySelectorAll(".song-cover,.service-cue,#keepClickBtn,#welcomeSafetyBtn").forEach(button => { button.disabled = true; });
    $("status").textContent = macOnline ? "MAC CONNECTED" : "MAC OFFLINE";
    $("status").className = "status " + (macOnline ? "online" : "offline");
    $("bridgeStatus").textContent = bridgeOnline ? "ABLETON CONNECTED" : "ABLETON OFFLINE";
    $("bridgeStatus").className = "status " + (bridgeOnline ? "bridge-online" : "bridge-offline");
  }

  function setPairingVisible(visible) {
    $("pairingScreen").hidden = !visible;
    $("remoteShell").classList.toggle("pairing-locked", visible);
    if (visible) setTimeout(() => $("pairingCodeInput").focus(), 80);
  }

  function pairingError(message) {
    $("pairingError").textContent = message || "";
    $("pairingError").hidden = !message;
  }

  async function pairDevice() {
    const code = $("pairingCodeInput").value.replace(/\D/g, "").slice(0, 6);
    $("pairingCodeInput").value = code;
    if (code.length !== 6) {
      pairingError("Enter all six digits.");
      return;
    }

    $("pairingConnectBtn").disabled = true;
    $("pairingConnectBtn").textContent = "Connecting…";
    pairingError("");

    try {
      const response = await fetch("/api/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code,
          deviceName: navigator.userAgent.includes("iPad") ? "iPad" : "PWA Remote"
        }),
        cache: "no-store"
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Pairing failed");
      token = data.token || "";
      if (!token) throw new Error("The Mac did not return a device token.");
      localStorage.setItem("lumaLiveToken", token);
      $("pairingCodeInput").value = "";
      setPairingVisible(false);
      showNotice("iPad paired with Luma Live.");
      await Promise.all([refreshLibrary(), refreshState()]);
    } catch (error) {
      pairingError(error.message || String(error));
    } finally {
      $("pairingConnectBtn").disabled = false;
      $("pairingConnectBtn").textContent = "Connect";
    }
  }

  async function api(path, options = {}) {
    if (!token) throw new Error("Pair this iPad with Luma Live first.");
    const response = await fetch(path, {
      method: options.method || "GET",
      headers: {
        "Content-Type": "application/json",
        "X-Luma-Token": token,
        ...(options.headers || {})
      },
      body: options.body == null
        ? undefined
        : typeof options.body === "string"
          ? options.body
          : JSON.stringify(options.body),
      cache: "no-store"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401) {
        token = "";
        localStorage.removeItem("lumaLiveToken");
        setPairingVisible(true);
      }
      throw new Error(data.error || "Luma Live request failed");
    }
    return data;
  }

  function setLibrary(payload) {
    const source = payload && payload.library && Array.isArray(payload.library.songs)
      ? payload.library
      : payload || {};
    state.songs = Array.isArray(source.songs) ? source.songs : state.songs;
    state.setlists = Array.isArray(source.setlists) ? source.setlists : state.setlists;
    if ("activeSetlistId" in source) state.activeSetlistId = source.activeSetlistId;
    if ("arrangement" in source) {
      if (state.arrangement?.setlistId !== source.arrangement?.setlistId) { state.performance = null; resetPerformanceSample(); }
      state.arrangement = source.arrangement;
    }
    renderPerform();
  }

  function currentPlacement() {
    const ctx = state.live && state.live.liveContext;
    if (!ctx || !state.arrangement) return null;
    return (state.arrangement.songs || []).find(song => song.instanceId === ctx.instanceId) || null;
  }

  function renderServicePicker() {
    const signature = state.setlists
      .map(item => item.id + ":" + item.title + ":" + item.items.length)
      .join("|") + "|active:" + (state.activeSetlistId || "");

    const select = $("serviceSelect");
    if (signature !== state.serviceSignature) {
      state.serviceSignature = signature;
      const previous = select.value;
      select.innerHTML = "";

      if (!state.setlists.length) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "No saved services";
        select.appendChild(option);
      } else {
        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "Choose a service…";
        select.appendChild(placeholder);

        state.setlists.forEach(setlist => {
          const option = document.createElement("option");
          option.value = setlist.id;
          option.textContent = setlist.title + " · " + setlist.items.length + " song" + (setlist.items.length === 1 ? "" : "s");
          select.appendChild(option);
        });
      }

      select.value = state.activeSetlistId || (state.setlists.some(item => item.id === previous) ? previous : "");
    }

    const selected = select.value;
    $("serviceLoadBtn").disabled = !selected;
    $("serviceLoadBtn").textContent = selected && selected === state.activeSetlistId ? "Resync Service" : "Load Service";
    $("serviceHelp").textContent = !state.arrangement && nativeSongs().length ? "Using existing Ableton Session scenes. No sync or rebuild required." : state.setlists.length
      ? (state.activeSetlistId
          ? "Active service is synced from the Luma Live library. Choose another service any time."
          : "Choose a saved service and Luma Live will sync its song and section locators into Ableton.")
      : "Create at least one setlist in the Mac app, then it will appear here automatically.";
  }

  async function syncSetlist(id) {
    if (!id) return;
    if (!confirm("Sync this saved Luma Live setlist and configure Ableton locators? Existing Session scenes do not require syncing.")) return;
    resetPerformanceSample();
    state.performance = null;
    $("serviceLoadBtn").disabled = true;
    $("serviceLoadBtn").textContent = "Syncing…";
    showError("");
    try {
      const data = await api("/api/setlists/" + encodeURIComponent(id) + "/sync", {
        method: "POST",
        body: {}
      });
      if (data.arrangement) state.arrangement = data.arrangement;
      if (data.state) state.live = data.state;
      if (data.library) setLibrary(data.library);
      else {
        state.activeSetlistId = id;
        await refreshLibrary();
      }
      renderAll();
      showNotice(data.syncError
        ? "Service loaded locally. Ableton locator sync is still pending."
        : "Service loaded and synced to Ableton.");
    } catch (error) {
      showError(error.message);
    } finally {
      renderServicePicker();
    }
  }

  function placementByInstance(id) {
    if (!state.arrangement) return null;
    return (state.arrangement.songs || []).find(song => song.instanceId === id) || null;
  }

  function activeScene() {
    if (state.live.activeSceneIndex == null) return null;
    const scenes = Array.isArray(state.live.scenes) ? state.live.scenes : [];
    return scenes.find(scene => Number(scene.index) === Number(state.live.activeSceneIndex)) || null;
  }

  function sceneLabel(scene, fallbackIndex) {
    return scene && String(scene.name || "").trim()
      ? scene.name
      : "Scene " + ((scene && Number.isFinite(Number(scene.number))) ? scene.number : fallbackIndex + 1);
  }

  function liveColor(value, fallback = "#23272d") {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    const rgb = n & 0xFFFFFF;
    return "#" + rgb.toString(16).padStart(6, "0");
  }

  function readableText(hex) {
    const clean = String(hex || "").replace("#", "");
    if (clean.length !== 6) return "#f3f4f5";
    const r = parseInt(clean.slice(0,2),16);
    const g = parseInt(clean.slice(2,4),16);
    const b = parseInt(clean.slice(4,6),16);
    return (r * 299 + g * 587 + b * 114) / 1000 > 155 ? "#101214" : "#ffffff";
  }

  async function direct(command) {
    const changesPlayback = ["stop_playback","start_playback","fire_scene","stop_all_clips","fire_clip","stop_tracks_keep_click","safety_welcome"].includes(command.type);
    if (changesPlayback) resetPerformanceSample();
    const data = await api("/api/direct", { method: "POST", body: { command } });
    if (changesPlayback) resetPerformanceSample();
    if(nativeMode() && ["stop_playback","stop_all_clips","fire_scene","fire_clip","stop_tracks_keep_click","safety_welcome"].includes(command.type)) {
      state.nativeSession={...(state.nativeSession||{completed:[]}),mode:"service",observed:null,misses:0,reason:command.type==="stop_tracks_keep_click"?"Session tracks stopped · click enabled":command.type==="safety_welcome"?"Welcome launched":command.type==="stop_playback"||command.type==="stop_all_clips"?"Stopped · service not advanced":"Service scene selected"};
    }
    if (["fire_scene","fire_clip","safety_welcome"].includes(command.type)) {
      state.performance = {...(state.performance || {setlistId:state.arrangement?.setlistId,completed:[]}),mode:"service",manual:"session",sample:null,reason:"Session scene selected"};
    } else if (["stop_playback","stop_tracks_keep_click","stop_all_clips"].includes(command.type) && state.performance) {
      state.performance = {...state.performance,reason:"Stopped · service not advanced"};
    }
    if (data.state) {
      state.live = data.state;
      renderAll();
    }
    return data;
  }

  async function jumpTo(song, sectionId) {
    if (!song) return;
    resetPerformanceSample();
    showError("");
    try {
      const data = await api("/api/jump", {
        method: "POST",
        body: {
          instanceId: song.instanceId,
          songId: song.songId,
          sectionId: sectionId || null
        }
      });
      resetPerformanceSample();
      if (data.state) state.live = data.state;
      if (!sectionId) {
        state.performance = {...(state.performance || {setlistId:state.arrangement?.setlistId,completed:[]}),mode:"song",manual:null,sample:null,completed:(state.performance?.completed||[]).filter(id=>id!==song.instanceId),reason:"Song selected"};
      }
      renderAll();
      if (sectionId && state.live && state.live.queuedJump) {
        const section = (song.sections || []).find(item => item.id === sectionId);
        showNotice("Queued " + (section ? section.name : "section") + " for the next bar.");
      } else {
        const ctx = state.live.liveContext;
        if (sectionId && (!ctx || ctx.sectionId !== sectionId)) {
          await new Promise(resolve => setTimeout(resolve, 120));
          await refreshState();
        }
      }
    } catch (error) {
      showError(error.message);
    }
  }

  async function jumpAdjacentSong(direction) {
    if (nativeMode()) {
      const songs=nativeSongs();
      const index=songs.findIndex(s=>s.instanceId===state.nativeSession?.selected);
      const target=songs[index+direction];
      if(target) await launchNativeSong(target);
      return;
    }
    const ctx = state.live && state.live.liveContext;
    if (!ctx) {
      const first = state.arrangement && state.arrangement.songs && state.arrangement.songs[0];
      if (direction > 0 && first) await jumpTo(first, null);
      return;
    }
    const ref = direction < 0 ? ctx.previousSong : ctx.nextSong;
    const placement = ref && placementByInstance(ref.instanceId);
    if (placement) await jumpTo(placement, null);
  }

  async function jumpAdjacentSection(direction) {
    const ctx = state.live && state.live.liveContext;
    const arrangement = state.arrangement;
    const placement = currentPlacement() || (arrangement && arrangement.songs && arrangement.songs[0]) || null;
    if (!placement) return;
    const sections = placement.sections || [];
    let index = ctx && ctx.sectionId ? sections.findIndex(section => section.id === ctx.sectionId) : -1;
    if (direction > 0 && index < 0) index = -1;
    if (direction < 0 && index < 0) return;
    const target = sections[index + direction];
    if (target) await jumpTo(placement, target.id);
  }

  function renderCurrentScene() {
    const scene = activeScene();
    const tempo = Number.isFinite(Number(state.live.tempo)) ? Number(state.live.tempo) : null;
    $("currentScene").textContent = scene ? sceneLabel(scene, scene.index) : "No active scene";
    $("sceneMeta").textContent = [
      state.live.isPlaying ? "Playing" : "Stopped",
      tempo != null ? Math.round(tempo * 10) / 10 + " BPM" : null,
      scene ? sceneLabel(scene, scene.index) : null
    ].filter(Boolean).join(" · ");
    $("tempo").textContent = tempo != null ? Math.round(tempo * 10) / 10 : "--";
    if (document.activeElement !== $("tempoInput") && tempo != null) $("tempoInput").value = String(Math.round(tempo * 10) / 10);
    $("tempoHint").textContent = scene && scene.tempoEnabled && Number(scene.tempo) > 0
      ? "Current row is assigned " + Math.round(Number(scene.tempo) * 10) / 10 + " BPM in Ableton."
      : "Current Live tempo.";
    $("playBtn").classList.toggle("active", !!state.live.isPlaying);
    $("keepClickBtn").disabled = !state.macOnline || !state.live.bridgeConnected || safetyPending;
    $("welcomeSafetyBtn").disabled = !state.macOnline || !state.live.bridgeConnected || safetyPending || !welcomeTarget(state.live.scenes);
    $("welcomeSafetyBtn").title = welcomeTarget(state.live.scenes) ? "Stop Session clips and launch the existing Welcome scene" : "Requires exactly one scene named Welcome";
    $("clickState").textContent = state.live.metronome ? "CLICK ON" : "CLICK OFF";
  }

  function renderPerformScenes() {
    const allScenes = Array.isArray(state.live.scenes) ? state.live.scenes : [];
    const songIndices = new Set(nativeSongs().map(song=>song.sceneIndex));
    const scenes = allScenes.filter(scene=>!songIndices.has(scene.index) && !(nativeMode() && coverSlug(scene.name) && !serviceCueColor(scene.name)) && !/^\s*(tempo cue|bpm cue)\s*:/i.test(scene.name||""));
    const tempoScenes=allScenes.filter(scene=>/^\s*(tempo cue|bpm cue)\s*:/i.test(scene.name||""));
    const tempoHost=$("tempoScenes");
    const tempoSig=JSON.stringify(tempoScenes.map(s=>[s.index,s.name]));
    if(tempoHost.dataset.signature!==tempoSig){
      tempoHost.dataset.signature=tempoSig;tempoHost.replaceChildren();
      tempoScenes.forEach(scene=>{const b=document.createElement("button");b.className="perform-scene";b.textContent=scene.name;b.dataset.sceneIndex=scene.index;b.addEventListener("click",()=>direct({type:"fire_scene",args:{scene:{name:scene.name}}}).catch(e=>showError(e.message)));tempoHost.append(b);});
    }
    $("tempoSceneDetails").hidden=!tempoScenes.length;
    tempoHost.querySelectorAll("button").forEach(b=>b.disabled=!state.macOnline||!state.live.bridgeConnected);
    $("sceneCount").textContent = scenes.length + " scene" + (scenes.length === 1 ? "" : "s");
    const host = $("performScenes");
    const signature = scenes.map((scene, index) => [
      scene.index,
      scene.number || index + 1,
      scene.name || "",
      scene.tempoEnabled ? 1 : 0,
      Number(scene.tempo) || 0
    ].join(":")).join("|");

    if (signature !== state.performSceneSignature) {
      state.performSceneSignature = signature;
      host.innerHTML = "";

      scenes.forEach((scene, index) => {
        const button = document.createElement("button");
        button.className = "perform-scene service-cue";
        const color=serviceCueColor(scene.name);
        if(color){button.style.setProperty("--cue-color",color);button.dataset.profile="true-red";}
        button.dataset.sceneIndex = scene.index;
        button.innerHTML =
          '<span>' + String((scene.number || index + 1)).padStart(2, "0") + '</span>' +
          '<strong>' + escapeHtml(sceneLabel(scene, index)) + '</strong>' +
          '<small>' + (scene.tempoEnabled && Number(scene.tempo) > 0 ? Math.round(Number(scene.tempo) * 10) / 10 + " BPM" : "") + '</small>';
        button.addEventListener("click", () => direct({
          type: "fire_scene",
          args: { scene: { name: scene.name } }
        }).catch(error => showError(error.message)));
        host.appendChild(button);
      });

      if (!scenes.length) host.innerHTML = '<div class="empty">No Session View scenes available.</div>';
    }

    host.querySelectorAll(".perform-scene").forEach(button => {
      button.classList.toggle("active", state.live.activeSceneIndex != null && Number(button.dataset.sceneIndex) === Number(state.live.activeSceneIndex));
      button.disabled = !state.macOnline || !state.live.bridgeConnected;
    });
  }

  // Existing Arrangement placements are authoritative, including repeated songs.
  const coverPalettes = [
    ["#32131e", "#f35b63"], ["#15273c", "#70a3ff"],
    ["#173931", "#5bcab0"], ["#332241", "#c4a3ff"],
    ["#432b1c", "#ffb471"], ["#282a37", "#a8b9e4"]
  ];
  let coverJumpPending = false;
  async function launchNativeSong(song) {
    if (coverJumpPending || !state.macOnline || !state.live.bridgeConnected) return;
    const matches=(state.live.scenes||[]).filter(s=>s.name===song.sceneName);
    if(matches.length!==1 || matches[0].index!==song.sceneIndex) return showError("Scene mapping changed. Refresh before launching.");
    coverJumpPending=true;renderSongCovers();
    try {
      await direct({type:"fire_scene",args:{scene:{name:song.sceneName}}});
      state.nativeSession={...(state.nativeSession||{completed:[]}),selected:song.instanceId,observed:null,misses:0,mode:"song",manualService:false,reason:"Scene launched · waiting for playback"};
      state.nativeSession.completed=state.nativeSession.completed.filter(id=>id!==song.instanceId);
      renderPerform();
    } catch(error){showError(error.message+" · Check Ableton before retrying.");}
    finally {coverJumpPending=false;renderSongCovers();}
  }
  function renderSongCovers() {
    const host = $("songCovers");
    const songs = coverSongs();
    const ctx = state.live && state.live.liveContext;
    $("songCoverCount").textContent = songs.length + (songs.length === 1 ? " song" : " songs");
    const signature = JSON.stringify(songs.map(s => [s.instanceId,s.title,s.key,s.bpm,coverSlug(s.title)]));
    if (signature !== state.songCoverSignature) {
      state.songCoverSignature = signature;
      host.replaceChildren();
      songs.forEach((song,index) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "song-cover";
        button.dataset.instanceId = song.instanceId;
        const normalized = String(song.title || "").toLowerCase();
        const paletteIndex = /hineh/.test(normalized) ? 0 : /coritos/.test(normalized) ? 4 : /thank god/.test(normalized) ? 2 : /great thou/.test(normalized) ? 1 : /hallelujah/.test(normalized) ? 3 : index % coverPalettes.length;
        const palette = coverPalettes[paletteIndex];
        button.style.setProperty("--cover-base",palette[0]);
        button.style.setProperty("--cover-accent",palette[1]);
        const number = document.createElement("span");
        number.className = "cover-number";
        number.textContent = nativeMode() ? "SCENE " + String(song.sceneIndex+1).padStart(2,"0") : "AD26 / " + String(index + 1).padStart(2,"0");
        button.dataset.pattern = String(index % 3);
        const title = document.createElement("strong");
        title.textContent = song.title || "Untitled song";
        const meta = document.createElement("small");
        meta.textContent = [nativeMode()?"Scene "+(song.sceneIndex+1):null,song.key,song.bpm ? song.bpm + " BPM" : null].filter(Boolean).join(" · ") || "Arrangement";
        const art = document.createElement("div");
        art.className = "cover-art";
        art.append(number,title);
        const slug=coverSlug(song.title);
        if(slug){
          const image=document.createElement("img");
          image.className="cover-image";image.alt="";image.decoding="async";
          image.addEventListener("load",()=>art.classList.add("has-artwork"));
          image.addEventListener("error",()=>{art.classList.remove("has-artwork");image.remove();});
          image.src="/covers/"+slug+".jpg";art.prepend(image);
        }
        button.setAttribute("aria-label",song.title+(nativeMode()?" · Scene "+(song.sceneIndex+1):""));
        const footer = document.createElement("div");
        footer.className = "cover-footer";
        const status = document.createElement("span");
        status.className = "cover-state";
        const caption=document.createElement("span");caption.className="cover-caption";caption.textContent=song.title;
        footer.append(caption,meta,status);
        button.append(art,footer);
        button.addEventListener("click",async () => {
          if (nativeMode()) { await launchNativeSong(song); return; }
          if (coverJumpPending || !state.macOnline || !state.live.bridgeConnected) return;
          coverJumpPending = true;
          renderSongCovers();
          try { await jumpTo(song,null); }
          finally { coverJumpPending = false; renderSongCovers(); }
        });
        host.append(button);
      });
      if (!songs.length) {
        const empty = document.createElement("p");
        empty.className = "muted";
        empty.textContent = "No recognized song scenes. Session scenes remain available below.";
        host.append(empty);
      }
    }
    host.querySelectorAll(".song-cover").forEach(button => {
      const native=nativeMode();
      const perf=native?state.nativeSession:state.performance;
      const done=(perf?.completed||[]).includes(button.dataset.instanceId);
      const selected=native?perf?.selected:ctx?.instanceId;
      const active=!done && selected===button.dataset.instanceId && (!native || perf?.mode==="song");
      const selectedIndex=songs.findIndex(s=>s.instanceId===selected);
      const next=!done&&!active&&(native?songs.slice(selectedIndex+1).find(s=>!(perf?.completed||[]).includes(s.instanceId))?.instanceId===button.dataset.instanceId:ctx?.nextSong?.instanceId===button.dataset.instanceId||(!ctx&&songs.find(s=>!(perf?.completed||[]).includes(s.instanceId))?.instanceId===button.dataset.instanceId));
      const playing=native?perf?.observed===button.dataset.instanceId&&state.live.isPlaying:state.live.isPlaying&&state.performance?.manual!=="session";
      button.querySelector(".cover-state").textContent=done?"COMPLETE":active&&playing?"NOW PLAYING":active?"SELECTED":next?"UP NEXT":"READY";
      button.classList.toggle("completed",done);
      button.classList.toggle("active",active);
      button.setAttribute("aria-current",active ? "true" : "false");
      button.disabled = coverJumpPending || !state.macOnline || !state.live.bridgeConnected;
    });
  }

  function renderArrangement() {
    if(nativeMode()) {
      const songs=nativeSongs(),song=nativeSelection(),index=songs.findIndex(s=>s.instanceId===song?.instanceId);
      $("currentSong").textContent=song?.title||"Choose a song";
      $("songMeta").textContent=song?"Session scene "+(song.sceneIndex+1)+(song.key?" · "+song.key:""):"Existing Ableton scenes";
      $("songPosition").textContent=index>=0?"Song "+(index+1)+" / "+songs.length:"—";
      $("previousSongBtn").disabled=index<=0||!state.live.bridgeConnected;
      $("nextSongBtn").disabled=index>=songs.length-1||!state.live.bridgeConnected;
      return;
    }
    const ctx = state.live && state.live.liveContext;
    const arrangement = state.arrangement;
    const firstPlacement = arrangement && arrangement.songs && arrangement.songs[0] ? arrangement.songs[0] : null;
    const placement = currentPlacement() || firstPlacement;
    const sections = placement ? placement.sections || [] : [];

    if (!ctx || !currentPlacement()) {
      if (placement) {
        $("currentSong").textContent = placement.title;
        $("songMeta").textContent = [
          "READY",
          placement.bpm ? placement.bpm + " BPM" : null,
          placement.key || null,
          placement.meter ? placement.meter.numerator + "/" + placement.meter.denominator : null,
          "Tap any section to move Ableton"
        ].filter(Boolean).join(" · ");
        $("songPosition").textContent = arrangement ? "Song 1 / " + arrangement.songs.length : "—";
        $("currentSection").textContent = "READY";
        $("nextSection").textContent = sections[0] ? sections[0].name : "—";
        $("previousSectionBtn").disabled = true;
        $("nextSectionBtn").disabled = sections.length === 0;
        $("previousSongBtn").disabled = true;
        $("nextSongBtn").disabled = !(arrangement && arrangement.songs && arrangement.songs.length);
      } else {
        $("currentSong").textContent = "No service loaded";
        $("songMeta").textContent = "Choose a saved service above to enable song and section control.";
        $("songPosition").textContent = "—";
        $("currentSection").textContent = "—";
        $("nextSection").textContent = "—";
        $("previousSectionBtn").disabled = true;
        $("nextSectionBtn").disabled = true;
        $("previousSongBtn").disabled = true;
        $("nextSongBtn").disabled = true;
      }
    } else {
      $("currentSong").textContent = ctx.songTitle;
      $("songMeta").textContent = [
        ctx.bpm ? ctx.bpm + " BPM" : null,
        ctx.key || null,
        ctx.meter ? ctx.meter.numerator + "/" + ctx.meter.denominator : null,
        Number.isFinite(ctx.currentBar) ? "Bar " + ctx.currentBar + "." + (ctx.beatInBar || 1) : null
      ].filter(Boolean).join(" · ");
      $("songPosition").textContent = arrangement ? "Song " + (ctx.songIndex + 1) + " / " + arrangement.songs.length : "—";
      $("currentSection").textContent = ctx.sectionName || "COUNT / PRE-ROLL";
      $("nextSection").textContent = ctx.nextSectionName || "END";
      $("previousSongBtn").disabled = !ctx.previousSong;
      $("nextSongBtn").disabled = !ctx.nextSong;

      const currentIndex = ctx.sectionId ? sections.findIndex(section => section.id === ctx.sectionId) : -1;
      $("previousSectionBtn").disabled = currentIndex <= 0;
      $("nextSectionBtn").disabled = sections.length === 0 || currentIndex >= sections.length - 1;
    }

    const signature = placement
      ? placement.instanceId + "|" + sections.map(section => section.id + ":" + section.name + ":" + section.localStartBar).join("|")
      : "";
    if (signature !== state.sectionSignature) {
      state.sectionSignature = signature;
      $("sectionGrid").innerHTML = "";
      sections.forEach((section, index) => {
        const button = document.createElement("button");
        button.className = "section-btn";
        button.dataset.sectionId = section.id;
        button.innerHTML =
          '<span>' + String(index + 1).padStart(2, "0") + '</span>' +
          '<strong>' + escapeHtml(section.name) + '</strong>' +
          '<small>Bar ' + section.localStartBar + '</small>';
        button.addEventListener("click", () => jumpTo(placement, section.id));
        $("sectionGrid").appendChild(button);
      });
    }

    $("sectionGrid").querySelectorAll(".section-btn").forEach(button => {
      button.classList.toggle("active", !!ctx && button.dataset.sectionId === ctx.sectionId);
    });
  }

  function renderMixer() {
    const tracks = Array.isArray(state.live.tracks) ? state.live.tracks : [];
    const signature = tracks.map(track => track.index + ":" + track.name).join("|");
    if (signature !== state.mixerSignature) {
      state.mixerSignature = signature;
      $("trackMixer").innerHTML = "";
      tracks.forEach(track => {
        const row = document.createElement("div");
        row.className = "mixer-row";
        row.dataset.trackIndex = track.index;
        row.innerHTML =
          '<span class="track-num">' + String(track.number || track.index + 1).padStart(2,"0") + '</span>' +
          '<strong class="track-name">' + escapeHtml(track.name) + '</strong>' +
          '<input class="track-volume" type="range" min="0" max="1" step="0.01" value="' + (Number.isFinite(Number(track.volume)) ? Number(track.volume) : 0.85) + '">' +
          '<span class="volume-value">--</span>' +
          '<button class="track-toggle mute">M</button>' +
          '<button class="track-toggle solo">S</button>';

        const slider = row.querySelector(".track-volume");
        slider.addEventListener("input", () => {
          row.querySelector(".volume-value").textContent = Math.round(Number(slider.value) * 100) + "%";
          clearTimeout(volumeTimers.get(track.index));
          volumeTimers.set(track.index, setTimeout(() => {
            direct({
              type: "set_track_volume",
              args: { track: { index: Number(track.index) }, value: Number(slider.value) }
            }).catch(() => {});
          }, 80));
        });
        row.querySelector(".mute").addEventListener("click", () => direct({
          type: "set_track_mute",
          args: { track: { index: Number(track.index) }, value: !track.mute }
        }).catch(error => showError(error.message)));
        row.querySelector(".solo").addEventListener("click", () => direct({
          type: "set_track_solo",
          args: { track: { index: Number(track.index) }, value: !track.solo }
        }).catch(error => showError(error.message)));
        $("trackMixer").appendChild(row);
      });
    }

    tracks.forEach(track => {
      const row = $("trackMixer").querySelector('[data-track-index="' + track.index + '"]');
      if (!row) return;
      const slider = row.querySelector(".track-volume");
      if (document.activeElement !== slider && Number.isFinite(Number(track.volume))) slider.value = Number(track.volume);
      row.querySelector(".volume-value").textContent = Math.round(Number(slider.value) * 100) + "%";
      row.querySelector(".mute").classList.toggle("active", !!track.mute);
      row.querySelector(".solo").classList.toggle("active", !!track.solo);
    });

    if (!tracks.length) $("trackMixer").innerHTML = '<div class="empty">Track controls appear when Ableton is connected.</div>';
  }

  function renderBusk() {
    const session = state.live && state.live.session;
    const tracks = session && Array.isArray(session.tracks) ? session.tracks : [];
    const scenes = session && Array.isArray(session.scenes) ? session.scenes : [];
    $("buskMeta").textContent = [
      (session && Number.isFinite(Number(session.trackCount)) ? session.trackCount : tracks.length) + " tracks",
      (session && Number.isFinite(Number(session.sceneCount)) ? session.sceneCount : scenes.length) + " scenes",
      Number.isFinite(Number(state.live.tempo)) ? Math.round(Number(state.live.tempo) * 10) / 10 + " BPM" : "-- BPM"
    ].join(" · ");

    const signature = JSON.stringify({
      tracks: tracks.map(t => [t.index,t.name,t.color,t.playingSlotIndex,t.firedSlotIndex,(t.clips||[]).map(c=>[c.sceneIndex,c.hasClip,c.name,c.color,c.isRecording])]),
      scenes: scenes.map(s => [s.index,s.name,s.tempoEnabled,s.tempo,s.isTriggered])
    });
    if (signature === state.buskSignature) return;
    state.buskSignature = signature;

    const host = $("buskGrid");
    host.innerHTML = "";
    if (!tracks.length || !scenes.length) {
      host.innerHTML = '<div class="empty">No Session View grid is available yet. Tap Sync after Ableton finishes loading.</div>';
      return;
    }

    const grid = document.createElement("div");
    grid.className = "session-matrix";
    grid.style.gridTemplateColumns = "150px 54px repeat(" + tracks.length + ", minmax(128px, 1fr))";

    const corner = document.createElement("div");
    corner.className = "matrix-label";
    corner.textContent = "SCENES";
    grid.appendChild(corner);
    const trackLabel = document.createElement("div");
    trackLabel.className = "matrix-label";
    trackLabel.textContent = "";
    grid.appendChild(trackLabel);

    tracks.forEach((track, index) => {
      const header = document.createElement("div");
      header.className = "track-header";
      header.style.borderTopColor = liveColor(track.color);
      header.innerHTML = '<span>' + (index + 1) + '</span><strong>' + escapeHtml(track.name) + '</strong>';
      grid.appendChild(header);
    });

    scenes.forEach((scene, sceneIndex) => {
      const info = document.createElement("div");
      info.className = "scene-info" + (Number(scene.index) === Number(state.live.activeSceneIndex) ? " active" : "");
      info.innerHTML =
        '<strong>' + escapeHtml(sceneLabel(scene, sceneIndex)) + '</strong>' +
        '<small>' + (sceneIndex + 1) + (scene.tempoEnabled && Number(scene.tempo) > 0 ? " · " + Math.round(Number(scene.tempo) * 10) / 10 + " BPM" : "") + '</small>';
      grid.appendChild(info);

      const launch = document.createElement("button");
      launch.className = "scene-launch";
      launch.textContent = "▶";
      launch.addEventListener("click", () => direct({
        type: "fire_scene",
        args: { scene: { index: Number(scene.index) } }
      }).catch(error => showError(error.message)));
      grid.appendChild(launch);

      tracks.forEach(track => {
        const clip = (track.clips || []).find(item => Number(item.sceneIndex) === Number(scene.index));
        const cell = document.createElement("button");
        const hasClip = !!(clip && clip.hasClip);
        const playing = Number(track.playingSlotIndex) === Number(scene.index);
        const fired = Number(track.firedSlotIndex) === Number(scene.index);
        cell.className = "clip-cell" + (hasClip ? " has-clip" : "") + (playing ? " playing" : "") + (fired ? " fired" : "");
        if (hasClip) {
          const bg = liveColor(clip.color, liveColor(track.color));
          cell.style.background = bg;
          cell.style.color = readableText(bg);
          cell.innerHTML = '<strong>' + escapeHtml(clip.name || "Clip") + '</strong>' + (playing ? '<span>▶</span>' : clip.isRecording ? '<span>●</span>' : '');
          cell.addEventListener("click", () => direct({
            type: "fire_clip",
            args: { trackIndex: Number(track.index), sceneIndex: Number(scene.index) }
          }).catch(error => showError(error.message)));
        } else {
          cell.innerHTML = '<span class="empty-dot">■</span>';
          cell.disabled = true;
        }
        grid.appendChild(cell);
      });
    });

    const stopLabel = document.createElement("div");
    stopLabel.className = "matrix-label stop-label";
    stopLabel.textContent = "TRACK STOP";
    grid.appendChild(stopLabel);
    grid.appendChild(document.createElement("div"));

    tracks.forEach(track => {
      const stop = document.createElement("button");
      stop.className = "track-stop";
      stop.textContent = "■ STOP";
      stop.addEventListener("click", () => direct({
        type: "stop_track",
        args: { trackIndex: Number(track.index) }
      }).catch(error => showError(error.message)));
      grid.appendChild(stop);
    });

    host.appendChild(grid);
  }

  function renderPerformanceMode() {
    const native=nativeMode();
    const performance = (native?state.nativeSession:state.performance) || {mode:"service",reason:"Ready"};
    const mode = performance.mode;
    const panel = document.querySelector('[data-page="perform"]');
    panel.dataset.performanceMode = mode;
    panel.dataset.source = native?"session":"arrangement";
    $("performanceModeTitle").textContent = state.arrangement?.title || (nativeSongs().some(s=>/introducci[oó]n.*hineh/i.test(s.title))&&nativeSongs().some(s=>/coritos/i.test(s.title))?"All Nations Sunday":"Live Service");
    $("songLiveBpm").textContent = Number.isFinite(state.live.tempo) ? String(Math.round(state.live.tempo*10)/10) : "—";
    $("performanceReason").textContent = performance.reason || "Ready";
    $("serviceModeBtn").setAttribute("aria-pressed",String(mode==="service"));
    $("songModeBtn").setAttribute("aria-pressed",String(mode==="song"));
    const ctx=state.live.liveContext;
    const progress=Math.round(Math.min(1,Math.max(0,Number(ctx?.progress)||0))*100);
    $("songLiveProgress").style.width=progress+"%";
    $("songLiveProgress").parentElement.setAttribute("aria-valuenow",String(progress));
    const transition=(state.arrangement?.transitions||[]).find(t=>t.fromInstanceId===ctx?.instanceId);
    const next=transition && placementByInstance(transition.toInstanceId);
    const ending=transition?.mode;
    if(native){ $("songEndingHint").textContent="Session playback · returns to service when clips end"; return; }
    $("songEndingHint").textContent=ending==="vamp" ? "Ending: vamp until released" : ending==="hold"||ending==="end" ? "Ending: return to service"+(next?" · Next: "+next.title:"") : next ? "Next programmed song: "+next.title : "Ending: return to service";
  }

  function renderPerform() {
    renderCurrentScene();
    renderPerformScenes();
    renderServicePicker();
    renderArrangement();
    renderSongCovers();
    renderPerformanceMode();
    renderMixer();
  }

  function renderAll() {
    setStatus(true, !!state.live.bridgeConnected);
    renderPerform();
    renderBusk();
  }

  function clearCommandPreview() {
    state.pendingCommandText = null;
    $("commandPreviewPanel").hidden = true;
    $("commandPreviewSummary").textContent = "—";
    $("commandPreviewMeta").textContent = "";
  }

  async function previewPlainCommand(text) {
    const value = String(text || "").trim();
    if (!value) return;
    $("commandPreviewBtn").disabled = true;
    try {
      showError("");
      const data = await api("/api/command/preview", { method: "POST", body: { text: value } });
      const preview = data.preview || {};
      state.pendingCommandText = value;
      $("commandPreviewSummary").textContent = preview.summary || "Ready to apply";
      $("commandPreviewMeta").textContent = [
        preview.requiresAbleton ? "ABLETON" : "LOCAL",
        preview.changesLibrary ? "CHANGES LIBRARY" : "LIVE CONTROL"
      ].join(" · ");
      $("commandPreviewPanel").hidden = false;
    } catch (error) {
      clearCommandPreview();
      showError(error.message);
    } finally {
      $("commandPreviewBtn").disabled = false;
    }
  }

  async function runPlainCommand(text) {
    const value = String(text || "").trim();
    if (!value) return;
    $("commandBtn").disabled = true;
    resetPerformanceSample();
    try {
      showError("");
      const data = await api("/api/command", { method: "POST", body: { text: value } });
      if (data.state) state.live = data.state;
      if (data.library) setLibrary(data.library);
      renderAll();
      showNotice(data.result && data.result.summary ? data.result.summary : "Command completed.");
      $("commandInput").value = "";
      clearCommandPreview();
    } catch (error) {
      showError(error.message);
    } finally {
      $("commandBtn").disabled = false;
    }
  }

  async function refreshState() {
    if (state.pollInFlight) return;
    state.pollInFlight = true;
    const generation = state.controlGeneration;
    try {
      const data = await api("/api/state");
      if (generation !== state.controlGeneration) return;
      state.live = data.state || {};
      if(nativeMode()) state.nativeSession=reduceNativeSession(state.nativeSession,state.live,nativeSongs());
      else state.performance = reducePerformance(state.performance,state.live,state.arrangement,Date.now());
      setStatus(true, !!state.live.bridgeConnected);
      renderAll();
      showError("");
    } catch (error) {
      setStatus(false, false);
      renderPerformanceMode();
      showError(error.message);
    } finally { state.pollInFlight = false; }
  }

  async function refreshLibrary() {
    try {
      const data = await api("/api/library");
      setLibrary(data);
      // Library health is not a fresh LiveAPI snapshot. Never re-enable controls from it.
      setStatus(true, !!state.live.bridgeConnected);
    } catch (error) {
      setStatus(false, false);
      showError(error.message);
    }
  }

  document.querySelectorAll(".tab").forEach(button => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach(item => item.classList.toggle("active", item === button));
      document.querySelectorAll(".page").forEach(page => page.classList.toggle("active", page.dataset.page === button.dataset.tab));
    });
  });

  $("serviceModeBtn").addEventListener("click", () => {
    if(nativeMode()){state.nativeSession={...(state.nativeSession||{completed:[]}),mode:"service",manualService:true,reason:"Service view"};renderPerformanceMode();return;}
    state.performance = {...(state.performance || {setlistId:state.arrangement?.setlistId,completed:[]}),mode:"service",manual:state.performance?.manual==="session"?"session":"service",reason:"Service view"};
    renderPerformanceMode();
  });
  $("songModeBtn").addEventListener("click", () => {
    if(nativeMode()){if(nativeSelection())state.nativeSession={...state.nativeSession,mode:"song",manualService:false,reason:"Song view"};renderPerformanceMode();return;}
    state.performance = {...(state.performance || {setlistId:state.arrangement?.setlistId,completed:[]}),mode:"song",manual:null,reason:"Song view"};
    renderPerformanceMode();
  });

  let safetyPending=false;
  async function runSafetyCommand(type) {
    if(safetyPending || !state.macOnline || !state.live.bridgeConnected) return;
    if(type==="safety_welcome" && !welcomeTarget(state.live.scenes)) return showError("Exactly one Welcome scene is required.");
    safetyPending=true;renderCurrentScene();
    try { await direct({type,args:{}}); showNotice(type==="safety_welcome"?"Welcome launched":"Session clips stopped · Live metronome enabled"); }
    catch(error){showError(error.message+" · Check Ableton before retrying.");}
    finally {safetyPending=false;renderCurrentScene();}
  }
  $("keepClickBtn").addEventListener("click",()=>runSafetyCommand("stop_tracks_keep_click"));
  $("welcomeSafetyBtn").addEventListener("click",()=>runSafetyCommand("safety_welcome"));
  $("playBtn").addEventListener("click", () => direct({ type: "start_playback", args: {} }).catch(error => showError(error.message)));
  $("stopBtn").addEventListener("click", () => direct({ type: "stop_playback", args: {} }).catch(error => showError(error.message)));
  $("stopAllBtn").addEventListener("click", () => direct({ type: "stop_all_clips", args: {} }).catch(error => showError(error.message)));
  $("refreshBtn").addEventListener("click", () => Promise.all([refreshLibrary(), refreshState()]));
  $("tempoOverrideBtn").addEventListener("click", () => {
    const bpm = Number($("tempoInput").value);
    if (!Number.isFinite(bpm) || bpm < 20 || bpm > 999) return showError("Tempo must be between 20 and 999 BPM.");
    direct({ type: "set_tempo", args: { bpm } }).catch(error => showError(error.message));
  });
  $("previousSceneBtn").addEventListener("click", () => {
    const scenes = state.live.scenes || [];
    const current = scenes.findIndex(scene => Number(scene.index) === Number(state.live.activeSceneIndex));
    const target = scenes[Math.max(0, current > 0 ? current - 1 : 0)];
    if (target) direct({ type: "fire_scene", args: { scene: { index: Number(target.index) } } }).catch(error => showError(error.message));
  });
  $("nextSceneBtn").addEventListener("click", () => {
    const scenes = state.live.scenes || [];
    const current = scenes.findIndex(scene => Number(scene.index) === Number(state.live.activeSceneIndex));
    const target = scenes[Math.min(scenes.length - 1, current >= 0 ? current + 1 : 0)];
    if (target) direct({ type: "fire_scene", args: { scene: { index: Number(target.index) } } }).catch(error => showError(error.message));
  });

  $("serviceSelect").addEventListener("change", renderServicePicker);
  $("serviceLoadBtn").addEventListener("click", () => syncSetlist($("serviceSelect").value));

  $("previousSectionBtn").addEventListener("click", () => jumpAdjacentSection(-1));
  $("nextSectionBtn").addEventListener("click", () => jumpAdjacentSection(1));
  $("previousSongBtn").addEventListener("click", () => jumpAdjacentSong(-1));
  $("nextSongBtn").addEventListener("click", () => jumpAdjacentSong(1));

  $("buskSyncBtn").addEventListener("click", () => refreshState());
  $("buskStopAllBtn").addEventListener("click", () => direct({ type: "stop_all_clips", args: {} }).catch(error => showError(error.message)));

  $("commandPreviewBtn").addEventListener("click", () => previewPlainCommand($("commandInput").value));
  $("commandBtn").addEventListener("click", () => runPlainCommand($("commandInput").value));
  $("commandApplyBtn").addEventListener("click", () => state.pendingCommandText && runPlainCommand(state.pendingCommandText));
  $("commandCancelBtn").addEventListener("click", clearCommandPreview);
  $("commandInput").addEventListener("input", clearCommandPreview);
  $("commandInput").addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      previewPlainCommand($("commandInput").value);
    }
  });

  $("pairingConnectBtn").addEventListener("click", pairDevice);
  $("pairingCodeInput").addEventListener("input", () => {
    const digits = $("pairingCodeInput").value.replace(/\D/g, "").slice(0, 6);
    $("pairingCodeInput").value = digits;
    pairingError("");
    if (digits.length === 6) pairDevice();
  });
  $("pairingCodeInput").addEventListener("keydown", event => {
    if (event.key === "Enter") pairDevice();
  });

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

  if (!token) {
    setStatus(false, false);
    setPairingVisible(true);
  } else {
    setPairingVisible(false);
    Promise.all([refreshLibrary(), refreshState()]).catch(() => {});
  }

  setInterval(() => { if (token) refreshState().catch(() => {}); }, 1000);
  setInterval(() => { if (token) refreshLibrary().catch(() => {}); }, 5000);
})();