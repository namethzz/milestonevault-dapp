const solc=require('solc'),fs=require('fs');
module.exports=(evm)=>{const out=JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources:{'M.sol':{content:fs.readFileSync(require('path').join(__dirname,'../contracts/MilestoneVault.sol'),'utf8')}},settings:{evmVersion:evm,optimizer:{enabled:true,runs:200},outputSelection:{'*':{'*':['abi','evm.bytecode.object','evm.deployedBytecode.object']}}}})));
if(out.errors)out.errors.forEach(e=>console.log(e.formattedMessage));return out.contracts['M.sol'].MilestoneVault;};
