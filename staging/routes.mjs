// vercel.json's redirects, rewrites and headers, applied the way Vercel applies
// them: headers on every match, then redirects, then a file in the output
// directory if one exists, then rewrites. Pure functions only.

// `/orientation/:path*` and `/orientation/service/:op` style sources. A trailing
// `/:name*` also matches the bare prefix, as on Vercel.
export function compileSource(source){
  const names=[];
  const pattern=source.split('/').slice(1).map((segment,i,all)=>{
    const param=/^:([A-Za-z_]\w*)(\*)?$/.exec(segment);
    if(!param)return '/'+segment.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    names.push(param[1]);
    if(param[2]&&i===all.length-1)return `(?:/(.*))?`;
    return param[2]?'/(.*)':'/([^/]+)';
  }).join('');
  const regex=new RegExp('^'+(pattern||'/')+'/?$');
  return pathname=>{
    const match=regex.exec(pathname);
    if(!match)return null;
    return Object.fromEntries(names.map((name,i)=>[name,match[i+1]===undefined?'':decodeURIComponent(match[i+1])]));
  };
}
// Fills `:name` in a destination from the matched params.
export const fill=(destination,params)=>destination.replace(/:([A-Za-z_]\w*)\*?/g,(whole,name)=>
  Object.hasOwn(params,name)?encodeURIComponent(params[name]).replace(/%2F/g,'/'):whole);

export function compileConfig(config){
  const each=list=>(list||[]).map(rule=>({...rule,match:compileSource(rule.source)}));
  return {redirects:each(config.redirects),rewrites:each(config.rewrites),headers:each(config.headers)};
}

export function headersFor(compiled,pathname){
  return compiled.headers.filter(rule=>rule.match(pathname)).flatMap(rule=>rule.headers.map(h=>[h.key,h.value]));
}
export function redirectFor(compiled,pathname){
  for(const rule of compiled.redirects){
    const params=rule.match(pathname);
    if(params)return {location:fill(rule.destination,params),status:rule.statusCode||(rule.permanent?308:307)};
  }
  return null;
}
// The first rewrite that matches, as a destination path plus query parameters.
export function rewriteFor(compiled,pathname){
  for(const rule of compiled.rewrites){
    const params=rule.match(pathname);
    if(!params)continue;
    const target=new URL(fill(rule.destination,params),'http://rewrite.invalid');
    return {pathname:target.pathname,query:Object.fromEntries(target.searchParams)};
  }
  return null;
}
