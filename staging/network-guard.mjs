// Staging refuses every outbound connection. Sockets to this machine (the local
// Postgres over TCP or a Unix socket, and the server's own port) still work;
// anything else is destroyed before a DNS lookup or a byte leaves, and recorded.
// fetch, http, https and tls all connect through net.Socket, so one hook covers them.
import dns from 'node:dns';
import net from 'node:net';

// 0.0.0.0 and :: are this machine's bind-all addresses: listen() resolves them,
// and a connection to them reaches this machine only.
const loopback=host=>host===undefined||host===null||host===''||host==='localhost'||
  /^127\.\d+\.\d+\.\d+$/.test(host)||['::1','::ffff:127.0.0.1','0.0.0.0','::'].includes(host);
// Resolving an IP literal is answered locally, so it never needs blocking; the
// connection to it still goes through the connect check.
const resolvesLocally=host=>loopback(host)||net.isIP(String(host))!==0;
// Pure: where a Socket#connect call is headed. Node's own callers pass their
// already-normalized arguments as a single array.
export function connectTarget(args){
  const first=Array.isArray(args[0])?args[0][0]:args[0];
  if(first&&typeof first==='object')return first.path?{path:String(first.path)}:{host:first.host,port:first.port};
  if(typeof first==='string'&&!/^\d+$/.test(first))return {path:first};
  return {host:typeof args[1]==='string'?args[1]:undefined,port:first};
}
export const allowed=target=>!!target.path||loopback(target.host);

let installed=null;
export function blockOutbound(){
  if(installed)return installed;
  const attempts=[];
  const connect=net.Socket.prototype.connect,lookup=dns.lookup,promisesLookup=dns.promises.lookup;
  const blocked=()=>Object.assign(new Error('Outbound network connections are blocked in staging.'),{code:'STAGING_NETWORK_BLOCKED'});
  net.Socket.prototype.connect=function(...args){
    const target=connectTarget(args);
    if(allowed(target))return connect.apply(this,args);
    attempts.push({kind:'connect',host:String(target.host),port:Number(target.port)||null});
    process.nextTick(()=>this.destroy(blocked()));
    return this;
  };
  dns.lookup=function(host,...rest){
    if(resolvesLocally(host))return lookup.call(this,host,...rest);
    attempts.push({kind:'dns',host:String(host)});
    const callback=rest.find(arg=>typeof arg==='function');
    process.nextTick(()=>callback?.(blocked()));
    return {};
  };
  dns.promises.lookup=async function(host,...rest){
    if(resolvesLocally(host))return promisesLookup.call(this,host,...rest);
    attempts.push({kind:'dns',host:String(host)});
    throw blocked();
  };
  installed={attempts,restore(){
    net.Socket.prototype.connect=connect;dns.lookup=lookup;dns.promises.lookup=promisesLookup;installed=null;
  }};
  return installed;
}
