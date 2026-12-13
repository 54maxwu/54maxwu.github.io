// Deletion-only reachability over two states per part: grounded G, and supported S.
// Witness links form a forest. Only descendants of a lost witness need reevaluation;
// an unanchored cycle cannot keep itself alive. Work yields inside edge traversals.
export class IncrementalSupport {
  constructor(entries, quantum = 128) {
    this.quantum = quantum;
    this.parts = entries.map(e=>e.part); this.ids = new Map(this.parts.map((p,i)=>[p,i]));
    this.roots = Uint8Array.from(entries,e=>!!e.root);
    this.eligible = Uint8Array.from(entries,e=>!!e.eligible);
    const deps=[]; this.offsets=new Uint32Array(entries.length*2+1);
    entries.forEach((e,i)=>{
      this.offsets[i*2]=deps.length;
      for(const p of e.below||[]){const id=this.ids.get(p);if(id!==undefined)deps.push(id*2+1);}
      this.offsets[i*2+1]=deps.length;deps.push(i*2);
      for(const p of e.lateral||[]){const id=this.ids.get(p);if(id!==undefined)deps.push(id*2);}
    });
    this.offsets[entries.length*2]=deps.length;this.edges=Uint32Array.from(deps);
    const size=entries.length*2;this.reverseOffsets=new Uint32Array(size+1);
    for(const dep of deps)this.reverseOffsets[dep+1]++;
    for(let i=1;i<=size;i++)this.reverseOffsets[i]+=this.reverseOffsets[i-1];
    const cursor=this.reverseOffsets.slice();this.reverseEdges=new Uint32Array(deps.length);
    for(let s=0;s<size;s++)for(let j=this.offsets[s];j<this.offsets[s+1];j++)this.reverseEdges[cursor[this.edges[j]]++]=s;
    this.supported=new Uint8Array(size);this.dirty=new Uint8Array(size);this.disabled=new Uint8Array(entries.length);
    this.parent=new Int32Array(size);this.firstChild=new Int32Array(size);
    this.nextSibling=new Int32Array(size);this.previousSibling=new Int32Array(size);this.causeOf=new Int32Array(size);
    this.reset();
  }
  live(s){return !this.disabled[s>>1]&&!this.parts[s>>1].dead;}
  detach(s){
    const p=this.parent[s];if(p<0)return;
    const previous=this.previousSibling[s],next=this.nextSibling[s];
    if(previous>=0)this.nextSibling[previous]=next;else this.firstChild[p]=next;
    if(next>=0)this.previousSibling[next]=previous;
    this.parent[s]=this.previousSibling[s]=this.nextSibling[s]=-1;
  }
  mark(s,p){
    this.detach(s);this.supported[s]=1;
    if(p>=0){this.parent[s]=p;const next=this.firstChild[p];this.nextSibling[s]=next;
      if(next>=0)this.previousSibling[next]=s;this.firstChild[p]=s;}
  }
  reset(){
    this.enabled=true;
    this.task=null;this.causes=new Map();this.invalid=[];this.invalidCauses=[];this.invalidHead=0;
    this.seeds=[];this.seedHead=0;this.propagate=[];this.propagateHead=0;this.changed=[];
    this.supported.fill(0);this.dirty.fill(0);this.disabled.fill(0);this.causeOf.fill(-1);
    for(const a of [this.parent,this.firstChild,this.nextSibling,this.previousSibling])a.fill(-1);
    const queue=[];
    for(let p=0;p<this.parts.length;p++)if(this.roots[p]&&this.live(p*2)){this.mark(p*2,-1);queue.push(p*2);}
    for(let h=0;h<queue.length;h++){
      const source=queue[h];
      for(let j=this.reverseOffsets[source];j<this.reverseOffsets[source+1];j++){
        const s=this.reverseEdges[j];if(!this.supported[s]&&this.live(s)){this.mark(s,source);queue.push(s);}
      }
    }
    this.stats={invalidated:0,units:0,slices:0,falls:0,maxSliceMs:0};
  }
  invalidate(part,att){
    if(!this.enabled)return;
    const p=this.ids.get(part);if(p===undefined)return;
    if(att!==undefined)this.causes.set(p,att);
    if(this.disabled[p])return;
    this.disabled[p]=1;
    // Removing an already unsupported part cannot invalidate another proof.
    // In particular, emitting a whole collapsed island must not restart the solve per fragment.
    if(!this.supported[p*2]&&!this.supported[p*2+1]&&this.firstChild[p*2]<0&&this.firstChild[p*2+1]<0)return;
    this.invalid.push(p*2,p*2+1);this.invalidCauses.push(p,p);
  }
  get pending(){return !!this.task||this.invalidHead<this.invalid.length;}
  cancel(){
    this.enabled=false;this.task=null;this.causes.clear();
    this.invalid=[];this.invalidCauses=[];this.invalidHead=0;this.seeds=[];this.seedHead=0;
    this.propagate=[];this.propagateHead=0;this.changed=[];this.dirty.fill(0);
  }
  get storageBytes(){return Object.values(this).reduce((n,a)=>n+(ArrayBuffer.isView(a)?a.byteLength:0),0);}
  *work(){
    let units=0;
    restart: while(true){
      while(this.invalidHead<this.invalid.length){
        const at=this.invalidHead++,s=this.invalid[at],cause=this.invalidCauses[at];
        if(!this.supported[s]&&this.dirty[s])continue;
        this.detach(s);this.supported[s]=0;this.causeOf[s]=cause;
        if(!this.dirty[s]){this.dirty[s]=1;this.changed.push(s);}
        this.seeds.push(s);this.stats.invalidated++;
        for(let child=this.firstChild[s];child>=0;child=this.nextSibling[child]){
          this.invalid.push(child);this.invalidCauses.push(cause);
          this.stats.units++;if(++units%this.quantum===0)yield;
        }
        this.stats.units++;if(++units%this.quantum===0)yield;
      }
      this.invalid=[];this.invalidCauses=[];this.invalidHead=0;
      while(this.seedHead<this.seeds.length){
        const s=this.seeds[this.seedHead++];
        if(!this.supported[s]&&this.live(s)){
          if(!(s&1)&&this.roots[s>>1]){this.mark(s,-1);this.propagate.push(s);}
          else for(let j=this.offsets[s];j<this.offsets[s+1];j++){
            const dep=this.edges[j];
            if(this.supported[dep]&&this.live(dep)){this.mark(s,dep);this.propagate.push(s);break;}
            this.stats.units++;
            if(++units%this.quantum===0){yield;if(this.invalid.length){this.seeds.push(s);continue restart;}}
          }
        }
        this.stats.units++;if(++units%this.quantum===0){yield;if(this.invalid.length)continue restart;}
      }
      this.seeds=[];this.seedHead=0;
      while(this.propagateHead<this.propagate.length){
        const source=this.propagate[this.propagateHead++];if(!this.supported[source]||!this.live(source))continue;
        for(let j=this.reverseOffsets[source];j<this.reverseOffsets[source+1];j++){
          const s=this.reverseEdges[j];
          if(this.dirty[s]&&!this.supported[s]&&this.live(s)){this.mark(s,source);this.propagate.push(s);}
          this.stats.units++;
          if(++units%this.quantum===0){yield;if(this.invalid.length){this.propagate.push(source);continue restart;}}
        }
      }
      this.propagate=[];this.propagateHead=0;
      for(const s of this.changed){
        if((s&1)&&!this.supported[s]&&this.live(s)&&this.eligible[s>>1]){
          this.stats.falls++;yield {part:this.parts[s>>1],att:this.causes.get(this.causeOf[s])??null};
          if(this.invalid.length)continue restart;
        }
        this.stats.units++;if(++units%this.quantum===0){yield;if(this.invalid.length)continue restart;}
      }
      while(this.changed.length){
        this.dirty[this.changed.pop()]=0;
        if(++units%this.quantum===0){yield;if(this.invalid.length)continue restart;}
      }
      if(this.invalid.length)continue;
      return;
    }
  }
  advance(budget=1,onFall=()=>{},clock=()=>performance.now()){
    if(!this.pending)return;
    const start=clock(),end=start+Math.max(0,budget);
    this.task??=this.work();
    do{
      const result=this.task.next();
      if(result.done){this.task=null;break;}
      if(result.value)onFall(result.value.part,result.value.att);
    }while(clock()<end);
    this.stats.slices++;this.stats.maxSliceMs=Math.max(this.stats.maxSliceMs,clock()-start);
  }
}
