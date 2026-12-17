import {defaultTtl,validKey} from './object-store.js';

// The interface the media op needs from a private store: put(key, bytes),
// has(key) and signedUrl(key, ttlSeconds). Staging uses localObjectStore from
// object-store.js. Production will use the adapter below over a private Vercel
// Blob store, which Tim creates later; until then there is no production store,
// and the media op answers that video is not available yet.

// Wraps a signer for a private Vercel Blob store. `presign(key, {ttl})` returns
// a URL the CDN accepts for one GET of one pathname until it expires, and
// `upload(key, bytes)` writes a private object. Both are injected, so this file
// holds no credential and adds no dependency.
export function blobStore({presign,upload,exists}){
  if(typeof presign!=='function')throw new Error('A blob store needs a presign function.');
  const checked=key=>{if(!validKey(key))throw Object.assign(new Error('Invalid object key.'),{status:400});return key};
  return {
    async put(key,bytes){
      if(typeof upload!=='function')throw new Error('This blob store was configured read-only.');
      await upload(checked(key),bytes);
      return {key,size:bytes.length};
    },
    async has(key){
      if(typeof exists!=='function')throw new Error('This blob store cannot check for objects.');
      return !!await exists(checked(key));
    },
    async signedUrl(key,ttl=defaultTtl){
      if(!Number.isInteger(ttl)||ttl<1||ttl>3600)throw Object.assign(new Error('Choose a link lifetime of 1 to 3600 seconds.'),{status:400});
      return presign(checked(key),{ttl});
    },
  };
}

// The store the handler uses when the caller does not pass one. Nothing is
// configured outside staging yet, so this is null and video stays unavailable.
let configured=null;
export const mediaStore=()=>configured;
export function setMediaStore(store){configured=store}
