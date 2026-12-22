import {defaultTtl,typeOf,validKey} from './object-store.js';

// The interface the media op needs from a private store: put(key, bytes),
// has(key) and signedUrl(key, ttlSeconds). Staging uses localObjectStore from
// object-store.js. Production uses vercelBlobStore below, over the private
// Vercel Blob store connected to the project.

// Wraps a signer for a private Vercel Blob store. `presign(key, {ttl})` returns
// a URL the CDN accepts for one GET of one pathname until it expires, and
// `upload(key, bytes)` writes a private object. Both are injected, so this file
// holds no credential.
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

// issueSignedToken is a control-API call, so one issued token (the API's
// default lifetime, one hour) signs every link a warm function hands out until
// it has less than a link's lifetime plus this margin left. presignUrl then
// signs each link locally, with no network call.
const signingMarginMs=60_000;
// Above this size an upload goes in parts, so a long clip survives a dropped request.
const multipartBytes=8*1024*1024;

// `sdk` is @vercel/blob (put, head, issueSignedToken, presignUrl and
// BlobNotFoundError), injected so tests use fakes. Credentials stay with the
// SDK: OIDC on Vercel, or BLOB_READ_WRITE_TOKEN for a person's terminal.
export function vercelBlobStore(sdk,{now=()=>Date.now()}={}){
  let token=null,pending=null;
  // The cached token, if it outlives the link by the margin; otherwise one
  // fresh token, shared by every request that asks while it is being issued.
  function signingToken(linkUntil){
    if(token&&token.validUntil-signingMarginMs>=linkUntil)return token;
    pending??=sdk.issueSignedToken({operations:['get'],pathname:'*'})
      .then(issued=>{token=issued;return issued})
      .finally(()=>{pending=null});
    return pending;
  }
  return blobStore({
    async presign(key,{ttl}){
      const validUntil=now()+ttl*1000;
      const issued=await signingToken(validUntil);
      return (await sdk.presignUrl(issued,{operation:'get',pathname:key,access:'private',validUntil})).presignedUrl;
    },
    upload:(key,bytes)=>sdk.put(key,bytes,{access:'private',addRandomSuffix:false,allowOverwrite:true,
      contentType:typeOf(key),multipart:bytes.length>multipartBytes}),
    async exists(key){
      try{await sdk.head(key);return true}
      catch(error){if(error instanceof sdk.BlobNotFoundError)return false;throw error}
    },
  });
}

// Pure: whether this runtime signs links from the production Blob store.
// Vercel production does once a store is connected (BLOB_STORE_ID for OIDC, or
// BLOB_READ_WRITE_TOKEN). A Vercel preview or development deployment never
// does, so a preview can never hand out links into the production store.
// Off Vercel, a person's terminal with a Blob token does (the course loader).
export function usesBlobStore(env){
  const credentials=!!(env.BLOB_READ_WRITE_TOKEN||env.BLOB_STORE_ID);
  if(env.VERCEL_ENV)return env.VERCEL_ENV==='production'&&credentials;
  return credentials;
}

// The store the handler uses when the caller does not pass one: the production
// Blob store where usesBlobStore says so, otherwise null, and the media op
// answers that video is not available yet. Decided once per process.
let configured;
async function productionMediaStore(env){
  if(!usesBlobStore(env)){
    if(env.VERCEL_ENV==='production')console.warn('Orientation media: no Blob store is connected, so films and photos are unavailable.');
    return null;
  }
  return vercelBlobStore(await import('@vercel/blob'));
}
export function mediaStore(env=process.env){
  configured??=productionMediaStore(env).catch(error=>{configured=undefined;throw error});
  return configured;
}
export function setMediaStore(store){configured=Promise.resolve(store)}
