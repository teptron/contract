// Compiles the contracts and the test fixtures with TRON's Solidity compiler into
// build/contracts.json: {compiler, input, output} of one standard-JSON run.
import {createRequire} from 'node:module';
import {readFile,mkdir,writeFile,rename} from 'node:fs/promises';
import {homedir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {componentRoot,buildFile} from './paths.mjs';
// The name a source is compiled under and its file. The name is part of the
// contract's metadata, so it is kept whatever directory the file is in.
export const files={
 'TronEnergyPool.sol':componentRoot+'src/TronEnergyPool.sol',
 'TronEnergyPoolProxy.sol':componentRoot+'src/TronEnergyPoolProxy.sol',
 'TepRewards.sol':componentRoot+'src/TepRewards.sol',
 'UnitPoolHarness.sol':componentRoot+'test/fixtures/UnitPoolHarness.sol',
 'ProxyTokenForwardingProbe.sol':componentRoot+'test/fixtures/ProxyTokenForwardingProbe.sol',
 'RefusingReceiver.sol':componentRoot+'test/fixtures/RefusingReceiver.sol',
 'ContractHolder.sol':componentRoot+'test/fixtures/ContractHolder.sol',
};
async function solc(){
 const require=createRequire(import.meta.url);
 const path=homedir()+'/.tronbox/solc/soljson_v0.8.20.js';
 // The first build downloads the compiler; it is kept in the home directory.
 try{await readFile(path);}catch{await require('tronbox/build/downloader.js')('0.8.20',false);}
 return require('solc/wrapper')(require(path));
}
// `selection`: more of the compiler's output than every contract gets.
export async function compile(from,to,selection={}){
 const compiler=await solc(),sources={};
 for(const [name,file]of Object.entries(from))sources[name]={content:await readFile(file,'utf8')};
 const input={language:'Solidity',sources,settings:{optimizer:{enabled:true,runs:200},evmVersion:'paris',outputSelection:{'*':{'*':['abi','evm.bytecode.object','evm.deployedBytecode.object','evm.deployedBytecode.immutableReferences','storageLayout']},...selection}}};
 const output=JSON.parse(compiler.compile(JSON.stringify(input)));
 for(const e of output.errors??[])console.log(e.formattedMessage);
 if(output.errors?.some(e=>e.severity==='error'))process.exit(1);
 await mkdir(new URL('./',to),{recursive:true});
 const temporary=new URL('contracts.'+process.pid+'.json',to);
 await writeFile(temporary,JSON.stringify({compiler:compiler.version(),input,output}));
 await rename(temporary,to);
 console.log(JSON.stringify({compiler:compiler.version(),contracts:Object.keys(output.contracts)}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await compile(files,buildFile);
