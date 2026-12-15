import {PublicKey} from '@solana/web3.js';
import {SharedRpcConnection as Connection} from '../rpc-connection.mjs';
import {validateInput} from '../http-policy.mjs';
import {assertSymbolAvailable,reserveLaunchSymbol} from '../launch-protections.mjs';
import {parseSignedMetadata, publicMetadata} from '../devnet-metadata.mjs';
import {metadataStatement} from '../../devnet-metadata.js';
import {createMetadataPublisher,verifyPublishedMetadata} from '../metadata-publication.mjs';
import {assertRpcNetwork,SOLANA_GENESIS} from '../../solana-network.js';
import {metadataStatementHash} from '../../atomic-launch-authorization.js';
import {standardMetadataLease} from '../custody-launch-wallet.mjs';
import {postStandardLaunch} from '../custody-launch-client.mjs';
import {requireDevnetGenerationAdmission,selectDevnetGenerationAdmission} from '../devnet-generation-admission.mjs';

// Dispatch after the shared HTTP authorization/rate checks and before wallet routes.
export function createTokenMetadataRoutes({store,solanaCluster,solanaRpcUrl,devnetMetadataOrigin,body,respond,
  allowMainnetPublishing = false, atomicLaunchEnabled = false,generation,
  connectionFactory=url=>new Connection(url,'confirmed'),
  publish = null, publisherFactory = createMetadataPublisher, verifyPublication = verifyPublishedMetadata}) {
  return async (req,res,url) => {
    if (req.method !== 'POST' || !['/api/token-metadata','/api/devnet-metadata'].includes(url.pathname)) return false;
    if (solanaCluster !== 'devnet' && (solanaCluster !== 'mainnet-beta'
      || !allowMainnetPublishing || url.pathname === '/api/devnet-metadata')) {
      respond(res,403,{error:'Metadata publishing is not enabled for this deployment.'}); return true;
    }
    const input=await body(req);
    const atomicEnabled=typeof atomicLaunchEnabled==='function'?await atomicLaunchEnabled():atomicLaunchEnabled;
    const {record,image,imageType,banner,bannerType}=validateInput(()=>parseSignedMetadata(input,{cluster:solanaCluster,atomicLaunchEnabled:atomicEnabled===true}));
    const retired=()=>{respond(res,409,{error:'This mint was retired. Start a new launch.'});return true;};
    let preparation,reserveSelected;const selected=selectDevnetGenerationAdmission(generation);if(selected){
      selected.assertStoreBindings({store});await selected.assertReleaseCurrent();const intent=input.generationMintIntent;
      const request={mint:record.mint,creator:record.creatorWallet,kind:intent?.kind,metadataStatementHash:await metadataStatementHash(record),mintIntentSignature:intent?.signature,creatorAuthorization:input};
      const {context}=requireDevnetGenerationAdmission(selected);
      preparation=context.custodyBootstrap?await selected.prepareLaunch(request):await postStandardLaunch({generation:selected,store,action:'metadata',input:request});
      if(request.kind==='protected-v3-launch'&&!input.authorization){
        const scope={mint:record.mint,preparationId:preparation.preparationId};
        const status=context.custodyBootstrap?await standardMetadataLease({generation:selected,...scope}):preparation;
        if(status.retired)return retired();
        reserveSelected=()=>context.custodyBootstrap?standardMetadataLease({generation:selected,...scope,reserve:true}):
          postStandardLaunch({generation:selected,store,action:'metadata-lease',input:scope});
      }
    }
    const existing=await store.readMetadata(record.mint);
    if (existing && metadataStatement(existing)!==metadataStatement(record)) {
      respond(res,409,{error:'Immutable metadata already exists for this mint.'}); return true;
    }
    let connection;
    try {
      connection=connectionFactory(solanaRpcUrl);
      await assertRpcNetwork(connection,solanaCluster);
    } catch {
      respond(res,503,{error:'The configured RPC network could not be verified. No ticker was reserved or metadata published.'}); return true;
    }
    assertSymbolAvailable(await store.read(),record);
    let saved,publication;
    try {
      // Save completed public pins before checking gateway propagation. A failed
      // public read can then resume verification without uploading again.
      const publishMetadata=publish || publisherFactory({onPublished:async pinned=>{
        saved=await store.writeMetadata(pinned,image,imageType,banner,bannerType);return saved;
      }});
      const prepared=existing || await publishMetadata({record:{...record,metadataOrigin:devnetMetadataOrigin},image,imageType,banner,bannerType});
      saved=await store.writeMetadata(prepared,image,imageType,banner,bannerType);
      publication=await verifyPublication(saved);
    } catch (error) {
      respond(res,503,{error:saved?.pinnedMetadata?.uri
        ? 'Your metadata was uploaded, but public access is not ready yet. Retry to check the saved upload before approving a launch transaction.'
        : /not configured/.test(error.message)
        ? 'Durable metadata storage is not configured. No launch transaction was prepared.'
        : 'Token metadata or image could not be published and verified publicly. Retry before approving a launch transaction.'});
      return true;
    }
    // Failed publication must not leave a lease for a transaction that the
    // client cannot yet prepare. Recheck availability atomically after publish.
    const reservation=reserveSelected?await reserveSelected():await reserveLaunchSymbol({store,record,
      mintExists:async mint=>Boolean(await connection.getAccountInfo(new PublicKey(mint),'confirmed'))});
    if(reservation.retired)return retired();
    respond(res,201,{cluster:solanaCluster,genesisHash:SOLANA_GENESIS[solanaCluster],uri:publication.uri,image:publicMetadata(saved).image,mint:saved.mint,publication,
      ...(preparation?{preparationId:preparation.preparationId}:{}),metadataStatementHash:await metadataStatementHash(saved),symbolReservationExpiresAt:new Date(reservation.expiresAt).toISOString()});
    return true;
  };
}

// Keep existing Devnet scripts and deployments compatible. Mainnet stays disabled
// until the release gate explicitly supplies allowMainnetPublishing.
export const createDevnetMetadataRoutes = createTokenMetadataRoutes;
