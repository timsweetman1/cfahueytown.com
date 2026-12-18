export async function api(op:string,input?:object){
 const response=await fetch('/orientation/service/'+op,input===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
 const data=await response.json();
 if(!response.ok)throw Object.assign(new Error(data.error||'Please try again.'),{status:response.status});
 return data;
}
export type Step={key:string;title:string;level:number|null};
export type Card={id:string;approved?:{at:string}|null;person:{name:string};station:{title:string};steps:Step[];stage:string;position:number;rev:number};
