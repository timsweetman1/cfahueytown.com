// Location guidance belongs to the signed-in course, never the public bundle.
// A missing or malformed optional configuration cannot prevent course access.
export function readShiftPlan(raw){
  if(!raw)return;
  try{
    const rows=JSON.parse(raw);
    if(Array.isArray(rows)&&rows.length>0&&rows.length<=10&&rows.every(row=>
      typeof row?.title==='string'&&row.title.trim()&&row.title.length<=120&&
      typeof row.detail==='string'&&row.detail.trim()&&row.detail.length<=1200
    ))return rows.map(({title,detail})=>({title,detail}));
  }catch{/* Use the standard trainer checklist. */}
}
