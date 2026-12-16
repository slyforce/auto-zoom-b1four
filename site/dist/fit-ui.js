"use strict";
(() => {
  const form=byId("fit-form"), chainRoot=byId("fit-chain"), status=byId("fit-status"), progress=byId("fit-progress");
  const categories=Object.keys(zoomHardwareCatalog), slots=[]; let controller=null;
  const models=(category)=>Object.keys(zoomHardwareCatalog[category]||{});
  const option=(value,label=value)=>{const o=document.createElement("option");o.value=value;o.textContent=label;return o;};
  function addSlot(category=categories[0], model=models(category)[0]) {
    if(slots.length>=5)return;
    const row=document.createElement("div"); row.className="fit-slot";
    const cat=document.createElement("select"); cat.setAttribute("aria-label","Effect category");
    categories.forEach(c=>cat.append(option(c)));
    const mod=document.createElement("select"); mod.setAttribute("aria-label","Effect model");
    const remove=document.createElement("button"); remove.type="button"; remove.className="quiet"; remove.textContent="Remove";
    const slot={row,cat,mod}; slots.push(slot);
    function sync(){mod.replaceChildren(...models(cat.value).map(m=>option(m))); if(models(cat.value).includes(model))mod.value=model; else model=mod.value;}
    cat.value=category; sync(); cat.onchange=()=>{model=models(cat.value)[0];sync();};
    remove.onclick=()=>{slots.splice(slots.indexOf(slot),1);row.remove();update();};
    row.append(cat,mod,remove); chainRoot.append(row); update();
  }
  function update(){byId("fit-add").disabled=slots.length>=5;byId("fit-submit").disabled=Boolean(controller);}
  function validChain(){
    if(!slots.length||slots.length>5)return "Use one to five effect slots.";
    const categories=slots.map(s=>s.cat.value);
    for(const category of ["amp","cab"])if(categories.filter(c=>c===category).length>1)return "A patch can contain at most one amp and one cabinet.";
    for(const slot of slots)if(!zoomHardwareCatalog[slot.cat.value]?.[slot.mod.value])return "Choose a supported B1 FOUR effect for every slot.";
    const ampIndex=categories.indexOf("amp"), cabIndex=categories.indexOf("cab");
    if(cabIndex>=0){
      if(ampIndex<0||cabIndex<ampIndex)return "Place a compatible amp before the cabinet.";
      const compatible={"AMPG SVT":"SVT8x10",BMAN100:"FD-B4x12"};
      const expected=compatible[slots[ampIndex].mod.value];
      if(expected!==slots[cabIndex].mod.value)return `Place ${expected} after ${slots[ampIndex].mod.value}.`;
    }
    return "";
  }
  async function b64(file){const bytes=new Uint8Array(await file.arrayBuffer());let s="";for(let i=0;i<bytes.length;i+=0x8000)s+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(s);}
  function delay(ms,signal){return new Promise((resolve,reject)=>{
    if(signal.aborted){reject(new DOMException("Aborted","AbortError"));return;}
    const finish=()=>{signal.removeEventListener("abort",cancel);resolve();};
    const cancel=()=>{clearTimeout(timerId);signal.removeEventListener("abort",cancel);reject(new DOMException("Aborted","AbortError"));};
    const timerId=setTimeout(finish,ms);signal.addEventListener("abort",cancel,{once:true});
  });}
  async function json(response){if(!response.ok){let msg="";try{const body=await response.json();msg=body.message||body.error||"";}catch{}throw Error(msg||`Service returned HTTP ${response.status}.`);}return response.json();}
  byId("fit-add").onclick=()=>addSlot();
  byId("fit-cancel").onclick=()=>{if(!controller)return;controller.abort();controller=null;status.textContent="Stopped waiting. The local firmware job continues until it finishes.";update();};
  const diInput=byId("fit-di"), styleLabel=byId("fit-style-label");
  const syncStyle=()=>{styleLabel.hidden=Boolean(diInput.files.length);};
  diInput.addEventListener("change",syncStyle);syncStyle();
  form.onsubmit=async e=>{
    e.preventDefault(); if(controller)return;
    const target=byId("fit-target").files[0], di=byId("fit-di").files[0]; if(!target)return;
    const maxBytes=20*1024*1024;
    if(target.size>maxBytes||(di&&di.size>maxBytes)){status.textContent="Each audio file must be 20 MiB or smaller.";return;}
    const start=Number(byId("fit-start").value), duration=Number(byId("fit-duration").value), budget=Number(byId("fit-budget").value), workers=Number(byId("fit-workers").value);
    if(!Number.isFinite(start)||start<0||!Number.isFinite(duration)||duration<0.5||duration>8||!Number.isInteger(budget)||budget<1||budget>12||![1,2,4].includes(workers)){status.textContent="Use a valid start, duration up to 8 seconds, budget from 1 to 12, and 1, 2, or 4 render workers.";return;}
    const chainError=validChain();if(chainError){status.textContent=chainError;return;}
    controller=new AbortController();const signal=controller.signal;byId("fit-cancel").hidden=false;update();
    try{
      progress.hidden=true;progress.removeAttribute("value");status.textContent="Checking local Ziddle service…";
      await json(await fetch("/api/health",{signal}));
      status.textContent="Preparing audio and submitting firmware search…";
      const payload={target_base64:await b64(target),target_filename:target.name,start_seconds:start,duration_seconds:duration,budget,workers,chain:slots.map(s=>({category:s.cat.value,model:s.mod.value}))};
      if(di){payload.di_base64=await b64(di);payload.di_filename=di.name;}
      else payload.generic_style=byId("fit-style").value;
      const job=await json(await fetch("/api/fit",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),signal}));
      if(!job.job_id)throw Error("Firmware service did not return a job ID.");
      while(true){await delay(900,signal);
        const state=await json(await fetch("/api/fit?job_id="+encodeURIComponent(job.job_id),{signal}));
        if(state.progress!=null&&state.total!=null){progress.max=state.total;progress.hidden=false;if(state.render_status==="candidate-start")progress.removeAttribute("value");else progress.value=state.progress;}
        if(state.status==="error")throw Error(state.message||"Firmware fit failed.");
        const active=Array.isArray(state.active_candidates)?state.active_candidates:[];
        status.textContent=active.length?`Rendering ${active.join(", ")} with Ziddle firmware… ${state.progress} of ${state.total} complete (${workers} in parallel).`:state.progress!=null&&state.total!=null?`Ziddle firmware search ${state.progress} of ${state.total} complete (${workers} in parallel).`:state.message||"Ziddle firmware search running…";
        if(state.status==="complete"||state.status==="done")break;
      }
      status.textContent="Loading firmware report…";
      const result=await json(await fetch("/api/fit?job_id="+encodeURIComponent(job.job_id)+"&result=1",{signal}));
      if(!result.report||!result.audio||typeof result.audio!=="object")throw Error("Firmware service returned an incomplete fit result.");
      const files={}; for(const [filename,encoded] of Object.entries(result.audio)){const binary=atob(encoded);const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));files[filename]=new File([bytes],filename,{type:"audio/wav"});}
      showLocalResult(result.report,files,result.report.title||"Firmware fit");
      status.textContent="Firmware fit complete. Candidate audio was rendered by Ziddle.";
    }catch(error){
      if(error.name!=="AbortError"&&error.message!=="Fit cancelled."){
        const networkFailure=error instanceof TypeError&&/fetch/i.test(error.message);
        status.textContent=networkFailure
          ? "Cannot reach the local Ziddle service. Start it with scripts/zoom-match-server start, then reload this page."
          : error.message||"Firmware fit failed.";
      }
    }
    finally{controller=null;byId("fit-cancel").hidden=true;update();}
  };
  addSlot("compressor","160 Comp");
  addSlot("distortion","Dark OD");
  addSlot("eq","BassGEQ");
  addSlot("amp","AMPG SVT");
  addSlot("cab","SVT8x10");
})();
