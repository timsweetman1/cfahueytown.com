// A preview's playback preferences and resume positions last only while it is open.
export type PlayerStorage=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
export function temporaryPlayerStorage():PlayerStorage{
 const entries=new Map<string,string>();
 return {
  getItem:key=>entries.get(key)??null,
  setItem:(key,value)=>{entries.set(key,value)},
  removeItem:key=>{entries.delete(key)}
 };
}

export function mediaQuery(version:string,step:number,preview:boolean){
 const endpoint=preview?'previewMedia':'media';
 return '/orientation/service/'+endpoint+'?version='+encodeURIComponent(version)+'&step='+step+'&kind=';
}
