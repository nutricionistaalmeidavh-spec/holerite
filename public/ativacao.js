const $=id=>document.getElementById(id);
$('notice').textContent=new URLSearchParams(location.search).get('aviso')||'';
$('form').addEventListener('submit',async event=>{
  event.preventDefault();
  $('submit').disabled=true;$('submit').textContent='Ativando…';$('notice').textContent='';
  const result=await window.artisysLicense.activate($('email').value,$('code').value).catch(()=>({ok:false,message:'Não foi possível ativar agora. Tente de novo.'}));
  if(result.ok)return;
  $('notice').textContent=result.message;$('submit').disabled=false;$('submit').textContent='Ativar';
});
