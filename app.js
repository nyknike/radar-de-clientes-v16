const $=id=>document.getElementById(id);
// V21.20.1: mesma CSP dos headers do servidor (lib/security.js), embutida
// como <meta> no site gerado para valer também hospedado fora do Radar.
const RADAR_CSP="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: http: https:; media-src 'self' data: blob: http: https:; connect-src 'self' https:; frame-src 'self' blob: data:; frame-ancestors 'self'; form-action 'self' https://wa.me https://*.mercadopago.com.br https://*.mercadopago.com https://*.mercadolivre.com.br; base-uri 'self'; object-src 'none'; worker-src 'self' blob:; manifest-src 'self'";
// V21.14.0: autenticação administrativa por sessão HttpOnly (senha informada uma vez).
const RADAR_AUTH_KEY="radarAdminTokenSessionV216";
const radarOriginalFetch=window.fetch.bind(window);
const radarProtectedPath=path=>/^\/api\/(state(?:$|\?)|demo\/[^/]+(?:$|\?)|public-sites\/|publish\/cloudflare|domain\/connect|ai\/(site-edit|site-create|generate-image|test)|integrations\/test|admin\/|auth\/(me|change-password|recovery-codes))/.test(path);
let radarLoginPromise=null;
function radarAskCredentials(){
  // V21.20.0: login por usuário/senha (campo de senha de verdade) ou pelo
  // segredo administrativo do dono, enquanto ele estiver ativado.
  return new Promise(resolve=>{
    const dialog=document.createElement("dialog");
    dialog.style.cssText="width:min(92vw,380px);max-width:calc(100vw - 24px);box-sizing:border-box;padding:20px";
    dialog.innerHTML=`<form method="dialog" style="min-width:0;width:100%;box-sizing:border-box"><h2 style="margin-top:0">Acesso administrativo do Radar</h2><p>Entre com seu usuário e senha. Se ainda não tem usuário, deixe o usuário vazio e informe o segredo administrativo (dono) no campo de senha.</p><label style="display:block;margin:10px 0">Usuário ou e-mail<input id="radarLoginUser" autocomplete="username" style="width:100%;padding:10px;margin-top:4px"></label><label style="display:block;margin:10px 0">Senha ou segredo administrativo<input id="radarLoginPassword" type="password" autocomplete="current-password" style="width:100%;padding:10px;margin-top:4px"></label><div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px"><button type="button" id="radarLoginCancel">Cancelar</button><button type="submit" id="radarLoginSubmit">Entrar</button></div><p style="margin:12px 0 0"><button type="button" id="radarLoginRecover" style="background:none;border:none;color:inherit;text-decoration:underline;cursor:pointer;padding:0">Esqueci minha senha — usar código de recuperação do dono</button></p></form>`;
    document.body.appendChild(dialog);
    const finish=value=>{dialog.close();dialog.remove();resolve(value)};
    dialog.querySelector("#radarLoginCancel").addEventListener("click",()=>finish(null));
    dialog.addEventListener("cancel",()=>finish(null));
    dialog.querySelector("form").addEventListener("submit",event=>{
      event.preventDefault();
      const username=dialog.querySelector("#radarLoginUser").value.trim();
      const password=dialog.querySelector("#radarLoginPassword").value;
      finish(username?{username,password}:{secret:password.trim()});
    });
    if(typeof dialog.showModal==="function")dialog.showModal();else dialog.setAttribute("open","");
    dialog.querySelector("#radarLoginRecover").addEventListener("click",async()=>{
      const username=dialog.querySelector("#radarLoginUser").value.trim();
      if(!username){alert("Informe primeiro o seu usuário (dono) no campo Usuário.");return}
      const code=prompt("Informe um código de recuperação (uso único):");
      if(!code)return;
      const newPassword=prompt("Nova senha (mínimo 10 caracteres, com letras e números):");
      if(!newPassword)return;
      const r=await radarOriginalFetch("/api/auth/recover",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,code,newPassword})});
      const d=await r.json().catch(()=>({}));
      alert(d.message||d.error||"Não foi possível recuperar o acesso.");
      if(r.ok){dialog.querySelector("#radarLoginPassword").value="";dialog.querySelector("#radarLoginPassword").focus();}
    });
    dialog.querySelector("#radarLoginUser").focus();
  });
}
async function radarCreateAdminSession(){
  if(radarLoginPromise)return radarLoginPromise;
  radarLoginPromise=(async()=>{
    const credentials=await radarAskCredentials();
    if(!credentials||(!credentials.password&&!credentials.secret))return false;
    const response=await radarOriginalFetch("/api/auth/login",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(credentials)});
    if(!response.ok){const data=await response.json().catch(()=>({}));alert(data.error||"Não foi possível iniciar a sessão administrativa.");return false;}
    return true;
  })().finally(()=>{radarLoginPromise=null});
  return radarLoginPromise;
}
async function radarFetch(input,init={}){
  const url=typeof input==="string"?input:input?.url||"";
  const path=url.startsWith(location.origin)?url.slice(location.origin.length):url;
  if(!radarProtectedPath(path))return radarOriginalFetch(input,init);
  const run=()=>{const headers=new Headers(init.headers||(input instanceof Request?input.headers:undefined));return radarOriginalFetch(input,{...init,headers,credentials:"same-origin"})};
  let response=await run();
  if(response.status===401){const ok=await radarCreateAdminSession();if(!ok)return response;response=await run();}
  return response;
}
window.fetch=radarFetch;
const SERVERS=["https://overpass-api.de/api/interpreter","https://overpass.kumi.systems/api/interpreter","https://overpass.private.coffee/api/interpreter","https://overpass.openstreetmap.fr/api/interpreter","https://maps.mail.ru/osm/tools/overpass/api/interpreter"];
const KEY="radarPlatformsV14",OLD_KEY="radarPlatformsV12",SALES_KEY="radarSalesPipelineV15",DEMO_EVENT_KEY="radarDemoEventsV152";
let editorMode=new URLSearchParams(location.search).has("editor");
let results=[],filter="all",here=null,ed=null,edMode="create",tab="dados",dev="mobile",previewId=null,logoURL="/logo.png",regionOpps=[];
let platforms=[];
let sales=[],guidedStartPending=false,serverSyncReady=false;
let serverPersistQueue=Promise.resolve();
const SALES_STAGES=[
 {id:"find",label:"Encontrar empresa",icon:"🔎"},
 {id:"analyze",label:"Analisar oportunidade",icon:"📊"},
 {id:"approach",label:"Abordar",icon:"💬"},
 {id:"demo",label:"Criar demonstração",icon:"🎨"},
 {id:"preview",label:"Cliente vê a prévia",icon:"👁️"},
 {id:"approved",label:"Cliente aprova",icon:"🤝"},
 {id:"paid",label:"Cliente paga",icon:"💳"},
 {id:"production",label:"Projeto em produção",icon:"⚙️"},
 {id:"published",label:"Site publicado",icon:"🌐"},
 {id:"domain",label:"Domínio conectado",icon:"🌍"},
 {id:"maintenance",label:"Manutenção",icon:"🔧"},
 {id:"renewal",label:"Renovação",icon:"🔄"}
];
const LEVELS={essential:{name:"Essencial",desc:"Site simples, rápido e objetivo.",pages:1},professional:{name:"Profissional",desc:"Site visual completo com imagens e seções avançadas.",pages:1},complete:{name:"Completo",desc:"Experiência completa com navegação e páginas/seções avançadas.",pages:7}};
const labels={restaurant:"Restaurante",pizza:"Pizzaria",fast_food:"Lanchonete",shop:"Loja",pet:"Pet Shop / Agro Pet",market:"Mercado / Conveniência",barber:"Barbearia",salon:"Salão / Beleza",cafe:"Café",gym:"Academia",clinic:"Clínica",hotel:"Hotel",car_repair:"Oficina",bakery:"Padaria",other:"Estabelecimento"};
const BUSINESS_MODULES={restaurant:["menu","reservations","orders","delivery","gallery","reviews","events"],pizza:["menu","orders","delivery","reservations","gallery","reviews"],fast_food:["menu","orders","delivery","reservations","gallery","reviews"],cafe:["menu","orders","gallery","reviews"],bakery:["menu","orders","gallery","reviews"],barber:["services","staff","booking","gallery","reviews"],salon:["services","staff","booking","gallery","reviews","offers"],pet:["catalog","services","booking","delivery","gallery","reviews"],shop:["catalog","orders","delivery","gallery","reviews","offers"],market:["catalog","offers","orders","delivery","gallery"],gym:["plans","classes","staff","trial","booking","gallery","reviews"],clinic:["specialties","staff","booking","faq","location"],hotel:["rooms","booking","gallery","reviews","location"],car_repair:["services","booking","quote","gallery","reviews"],other:["services","contact"]};
const DELIVERY_TYPES=["restaurant","pizza","fast_food","cafe","bakery"];
const MODULE_LABELS={deliveryMode:"Modo Entregador · cardápio + carrinho",menu:"Cardápio completo",catalog:"Catálogo",services:"Serviços",staff:"Equipe / profissionais",booking:"Agendamento",reservations:"Reservas",orders:"Pedidos",delivery:"Entrega / retirada",gallery:"Galeria",reviews:"Avaliações",events:"Eventos",offers:"Ofertas",plans:"Planos",classes:"Aulas / horários",trial:"Aula experimental",specialties:"Especialidades",faq:"FAQ",location:"Localização",rooms:"Quartos / acomodações",quote:"Orçamento"};
const FEATURE_DESCS={deliveryMode:"Experiência opcional estilo iFood: cardápio com fotos, categorias, carrinho, dados de entrega/retirada e pedido enviado diretamente ao WhatsApp do estabelecimento.",menu:"Categorias, itens, preços, descrições, fotos e botão de pedido.",catalog:"Produtos com foto, preço, categoria, variações e contato.",services:"Serviços, duração, preço e descrição.",staff:"Profissionais com nome, função, foto e especialidade.",booking:"Fluxo serviço → profissional → data → horário → confirmação via WhatsApp.",reservations:"Solicitação de reserva com data, horário e quantidade de pessoas.",orders:"Pedido pelo WhatsApp com item e observações.",delivery:"Entrega, retirada ou consumo no local com instruções configuráveis.",gallery:"Fotos do espaço, produtos, trabalhos e ambiente.",reviews:"Avaliações adicionadas manualmente pelo administrador.",events:"Eventos, grupos e solicitações de orçamento.",offers:"Destaques, promoções e campanhas.",plans:"Planos e condições editáveis.",classes:"Modalidades e horários editáveis.",trial:"Formulário para solicitar aula experimental.",specialties:"Especialidades e serviços oferecidos.",faq:"Perguntas e respostas editáveis.",location:"Endereço, mapa e contatos.",rooms:"Acomodações, comodidades e solicitação de reserva.",quote:"Formulário de orçamento que monta mensagem para WhatsApp."};
function defaultModules(type){return (BUSINESS_MODULES[type]||BUSINESS_MODULES.other).map(k=>({k,on:true}));}
function moduleOn(p,k){return !!((p.modules||[]).find(m=>m.k===k)?.on);}
function ensureBusinessData(p){p.items=Array.isArray(p.items)?p.items:[];p.items=p.items.map(i=>({...i,active:i.active!==false,trackStock:!!i.trackStock,stock:Math.max(0,Number(i.stock)||0),options:Array.isArray(i.options)?i.options:[]}));p.modules=Array.isArray(p.modules)?p.modules:defaultModules(p.type);const wanted=new Set(BUSINESS_MODULES[p.type]||BUSINESS_MODULES.other);wanted.forEach(k=>{if(!p.modules.some(m=>m.k===k))p.modules.push({k,on:true})});if(DELIVERY_TYPES.includes(p.type)&&!p.modules.some(m=>m.k==="deliveryMode"))p.modules.push({k:"deliveryMode",on:false});if(!Array.isArray(p.staff))p.staff=[];if(!Array.isArray(p.services))p.services=[];if(!Array.isArray(p.plans))p.plans=[];if(!Array.isArray(p.classes))p.classes=[];if(!Array.isArray(p.rooms))p.rooms=[];if(!Array.isArray(p.specialties))p.specialties=[];if((p.type==="barber"||p.type==="salon")&&!p.services.length)p.services=(p.items||[]).map(i=>({name:i.name,price:i.price,duration:"45 min",desc:i.desc,img:i.img||""}));if((p.type==="barber"||p.type==="salon"||p.type==="gym"||p.type==="clinic")&&!p.staff.length)p.staff=[{name:"Profissional 1",role:"Atendimento",specialty:"",img:""},{name:"Profissional 2",role:"Atendimento",specialty:"",img:""}];if(p.type==="gym"&&!p.plans.length)p.plans=[{name:"Plano mensal",price:"",desc:"Sugestão — confirme valor e condições."},{name:"Plano trimestral",price:"",desc:"Sugestão — confirme valor e condições."}];if(p.type==="gym"&&!p.classes.length)p.classes=[{name:"Musculação",days:"Seg a Sex",time:"",desc:"Sugestão — confirme horários."},{name:"Funcional",days:"",time:"",desc:"Sugestão — confirme horários."}];if(p.type==="hotel"&&!p.rooms.length)p.rooms=[{name:"Acomodação padrão",price:"",desc:"Sugestão — confirme diária e comodidades.",img:""},{name:"Acomodação superior",price:"",desc:"Sugestão — confirme diária e comodidades.",img:""}];if(p.type==="clinic"&&!p.specialties.length)p.specialties=[{name:"Especialidade 1",desc:"Sugestão — confirme os serviços oferecidos."},{name:"Especialidade 2",desc:"Sugestão — confirme os serviços oferecidos."}];return p;}
function seedBusinessData(p){ensureBusinessData(p);const k=tplKey(p.type);const menuSets={restaurant:["Prato executivo","Parmegiana","Filé grelhado","Frango grelhado","Massa da casa","Risoto do dia","Hambúrguer artesanal","Salada completa","Porção para compartilhar","Suco natural","Refrigerante","Sobremesa da casa"],pizza:["Calabresa","Mussarela","Portuguesa","Frango com catupiry","Margherita","Quatro queijos","Pepperoni","Vegetariana","Bacon","Doce de chocolate","Refrigerante 2L","Água"],fast_food:["X-Salada","X-Bacon","Hambúrguer artesanal","Batata frita","Nuggets","Hot dog","Combo 1","Combo 2","Milk-shake","Refrigerante","Suco","Sobremesa"],cafe:["Espresso","Cappuccino","Latte","Café coado","Pão de queijo","Croissant","Bolo da casa","Sanduíche","Torrada","Suco natural"],bakery:["Pão francês","Pão de queijo","Croissant","Bolo da casa","Torta","Salgado assado","Sanduíche","Café","Suco","Combo café + salgado"]};if(menuSets[k]&&(!p.items.length||p.contentIsSuggested)){const cats=k==="pizza"?"Pizzas":k==="cafe"?"Cafés":k==="bakery"?"Padaria":"Destaques";p.items=menuSets[k].map((name,i)=>({cat:i<8?cats:"Bebidas / Extras",name,price:"",desc:"Sugestão — confirme ingredientes, tamanho e preço.",img:""}));}return ensureBusinessData(p);}

const tplKey=t=>({restaurant:"restaurant",fast_food:"restaurant",cafe:"restaurant",bakery:"restaurant",pizza:"pizza",pet:"pet",barber:"barber",salon:"salon",shop:"shop",market:"market"})[t]||"generic";
/* ---------- Conteúdo automático por tipo (itens de exemplo, editáveis) ---------- */
const TPL={
restaurant:{kind:"Cardápio",about:n=>`${n} serve pratos preparados com ingredientes frescos e muito sabor. Venha nos visitar ou peça pelo WhatsApp.`,items:[["Pratos","Prato do dia","32,00","Acompanha arroz, feijão e salada"],["Pratos","Executivo","28,00",""],["Bebidas","Refrigerante lata","6,00",""],["Sobremesas","Sobremesa da casa","14,00",""]]},
pizza:{kind:"Cardápio",about:n=>`${n}: pizzas artesanais, massa leve e ingredientes selecionados. Peça pelo WhatsApp!`,items:[["Pizzas","Calabresa","45,00","Molho, mussarela, calabresa e cebola"],["Pizzas","Mussarela","42,00","Molho, mussarela e orégano"],["Pizzas","Portuguesa","49,00",""],["Bebidas","Refrigerante 2L","12,00",""]]},
barber:{kind:"Serviços",about:n=>`${n}: cortes modernos, barba e atendimento com hora marcada. Agende pelo WhatsApp.`,items:[["Serviços","Corte masculino","40,00","Máquina ou tesoura"],["Serviços","Barba","30,00","Toalha quente e navalha"],["Serviços","Corte + barba","65,00",""]]},
salon:{kind:"Serviços",about:n=>`${n} cuida da sua beleza com profissionais experientes. Veja os serviços e agende.`,items:[["Cabelo","Corte feminino","70,00",""],["Cabelo","Escova","50,00",""],["Unhas","Manicure","35,00",""]]},
shop:{kind:"Produtos",about:n=>`Conheça os produtos da ${n}. Novidades toda semana e atendimento pelo WhatsApp.`,items:[["Novidades","Produto destaque","59,90","Descreva o produto"],["Promoções","Produto em oferta","39,90",""]]},
pet:{kind:"Produtos e serviços",about:n=>`Conheça ${n}: produtos, cuidados e soluções para cães, gatos e outros animais.`,items:[["Cães","Ração para cães","","Sugestão — confirme marca, tamanho e preço."],["Gatos","Ração para gatos","","Sugestão — confirme marca, tamanho e preço."],["Acessórios","Acessórios pet","","Sugestão — substitua pelo produto real."],["Cuidados","Higiene e cuidados","","Sugestão — confirme os serviços disponíveis."]]},
market:{kind:"Produtos e ofertas",about:n=>`${n}: praticidade e bons preços perto de você. Confira as ofertas.`,items:[["Ofertas","Oferta da semana","9,99","Válida enquanto durar o estoque"],["Mercearia","Arroz 5kg","28,90",""],["Bebidas","Refrigerante 2L","8,99",""]]},
generic:{kind:"Serviços / produtos",about:n=>`Conheça ${n}. Fale com a gente pelo WhatsApp e saiba mais.`,items:[["Serviços","Serviço principal","0,00","Descreva o serviço"]]}};
const PRESETS=[
{id:"rest1",name:"Sabor Quente",for:["restaurant"],c1:"#c0392b",c2:"#3b1f14",font:"Georgia",dark:false},
{id:"piz1",name:"Forno à Lenha",for:["pizza"],c1:"#e31b23",c2:"#1a1a1a",font:"Trebuchet MS",dark:true},
{id:"barb1",name:"Navalha Dark",for:["barber"],c1:"#c9a24a",c2:"#111111",font:"Impact",dark:true},
{id:"sal1",name:"Beleza Rosé",for:["salon"],c1:"#c2587a",c2:"#4a1f33",font:"Georgia",dark:false},
{id:"shop1",name:"Vitrine Clean",for:["shop"],c1:"#2563eb",c2:"#0f172a",font:"Verdana",dark:false},
{id:"pet1",name:"Pet Natural",for:["pet"],c1:"#2f6f4e",c2:"#18352a",font:"Georgia",dark:false},
{id:"mkt1",name:"Feira Fresca",for:["market"],c1:"#16a34a",c2:"#14532d",font:"Verdana",dark:false},
{id:"gen1",name:"Essencial",for:["generic"],c1:"#5d70ff",c2:"#182336",font:"system-ui",dark:false},
{id:"gen2",name:"Noite",for:["generic"],c1:"#22d3ee",c2:"#0b1220",font:"system-ui",dark:true}];
const VISUAL_STYLES={auto:{name:"Automático",desc:"O Radar escolhe a composição."},premium:{name:"Premium",desc:"Elegante e sofisticado."},modern:{name:"Moderno",desc:"Limpo, forte e atual."},urban:{name:"Urbano",desc:"Ousado e editorial."},minimal:{name:"Minimalista",desc:"Espaço e simplicidade."},vibrant:{name:"Vibrante",desc:"Cores fortes e energia."}};
const LAYOUTS={heroSplit:"Imagem + texto",heroFull:"Hero cinematográfico",heroCentered:"Hero centralizado",editorial:"Editorial"};
const IMAGE_BANK={restaurant:["https://images.unsplash.com/photo-1515003197210-e0cd71810b5f?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=900&q=85"],pizza:["https://images.unsplash.com/photo-1574071318508-1cdbab80d002?auto=format&fit=crop&w=1200&q=85"],barber:["https://images.unsplash.com/photo-1621605815971-fbc98d665033?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1599351431202-1e0f0137899a?auto=format&fit=crop&w=900&q=85"],salon:["https://images.unsplash.com/photo-1560066984-138dadb4c035?auto=format&fit=crop&w=1200&q=85"],shop:["https://images.unsplash.com/photo-1441986300917-64674bd600d8?auto=format&fit=crop&w=1200&q=85"],market:["https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=1200&q=85"],generic:["https://images.unsplash.com/photo-1497366754035-f200968a6e72?auto=format&fit=crop&w=1200&q=85"]};
const FONTS=["system-ui","Georgia","Verdana","Trebuchet MS","Impact","Courier New","Arial","Palatino Linotype","Segoe UI"];
const SECTIONS={about:"Sobre",items:"Cardápio / Serviços / Produtos",gallery:"Galeria",reviews:"Avaliações",contact:"Contato",faq:"FAQ",team:"Equipe",offers:"Destaques / Ofertas",location:"Localização"};
/* ---------- V9: variedade visual + imagens relevantes ---------- */
const V9_VARIANTS=[
 {id:"atelier",label:"Ateliê",font:"Georgia",shape:"round",hero:"editorial",density:"comfortable",dark:false},
 {id:"bold",label:"Bold",font:"Impact",shape:"square",hero:"heroFull",density:"compact",dark:true},
 {id:"luxe",label:"Luxe",font:"Trebuchet MS",shape:"pill",hero:"heroCentered",density:"comfortable",dark:true},
 {id:"clean",label:"Clean",font:"system-ui",shape:"round",hero:"heroSplit",density:"comfortable",dark:false},
 {id:"editorial",label:"Editorial",font:"Verdana",shape:"square",hero:"editorial",density:"compact",dark:false},
 {id:"night",label:"Night",font:"Courier New",shape:"round",hero:"heroFull",density:"compact",dark:true}
];
/* ---------- V14 Designer: preserva o motor original e adiciona propostas ---------- */
const DESIGN_PROPOSALS=[
 {id:"design1",name:"Proposta 1 · Impacto",font:"system-ui",shape:"round",hero:"heroSplit",density:"comfortable",dark:false,visualStyle:"modern",c1:"#d89b3d",c2:"#191919"},
 {id:"design2",name:"Proposta 2 · Editorial",font:"Georgia",shape:"square",hero:"editorial",density:"comfortable",dark:false,visualStyle:"premium",c1:"#b86b4b",c2:"#241812"},
 {id:"design3",name:"Proposta 3 · Bold",font:"Trebuchet MS",shape:"pill",hero:"heroFull",density:"compact",dark:true,visualStyle:"urban",c1:"#22a6f2",c2:"#0b1220"}
];
const IMAGE_ROLES={restaurant:["Prato principal","Segundo prato","Ambiente","Destaque"],pizza:["Pizza principal","Outra pizza","Ambiente","Ingrediente / destaque"],fast_food:["Lanche principal","Combo","Ambiente","Destaque"],cafe:["Café / bebida","Doce / salgado","Ambiente","Destaque"],bakery:["Produto principal","Pães / doces","Ambiente","Destaque"],barber:["Corte principal","Outro trabalho","Ambiente","Barbeiro / equipe"],salon:["Serviço principal","Outro trabalho","Ambiente","Equipe"],pet:["Pet / atendimento","Banho / tosa","Ambiente","Produtos"],shop:["Produto principal","Coleção / produto","Loja","Destaque"],market:["Produto / seção","Produtos frescos","Mercado","Destaque"],gym:["Treino","Equipamentos","Ambiente","Equipe"],clinic:["Atendimento","Estrutura","Ambiente","Equipe"],hotel:["Quarto","Área do hotel","Ambiente","Destaque"],car_repair:["Serviço","Veículo","Oficina","Resultado"],generic:["Destaque","Serviço / produto","Ambiente","Equipe / detalhe"]};
function imageRoles(type){return IMAGE_ROLES[type]||IMAGE_ROLES.generic}
function makeDesignProposals(p){const gallery=(p.gallery||[]).filter(Boolean),pool=[...new Set([...gallery,...(RELEVANT_STOCK[tplKey(p.type)]||RELEVANT_STOCK.generic||[])].filter(Boolean))];let h=0;for(const c of String(p.id||p.name||""))h=(h*31+c.charCodeAt(0))>>>0;const base=pool.length?Array.from({length:4},(_,i)=>pool[(h+i*2)%pool.length]):["","","",""];return DESIGN_PROPOSALS.map((d,di)=>Object.assign({},d,{images:Array.from({length:4},(_,i)=>base[(i+di)%base.length]||"")}))}
function ensureDesignProposals(p){if(!Array.isArray(p.designProposals)||p.designProposals.length!==3)p.designProposals=makeDesignProposals(p);p.designProposals=p.designProposals.map((d,i)=>Object.assign({},DESIGN_PROPOSALS[i],d,{images:Array.isArray(d.images)?d.images.slice(0,4):["","","",""]}));p.designProposals.forEach(d=>{while(d.images.length<4)d.images.push("")});if(!Number.isInteger(p.selectedDesign)||p.selectedDesign<0||p.selectedDesign>2)p.selectedDesign=0;return p}
function applyDesignProposal(p,index){ensureDesignProposals(p);const d=p.designProposals[index]||p.designProposals[0];p.selectedDesign=index;p.font=d.font;p.btn=d.shape;p.layoutVariant=d.hero;p.density=d.density;p.dark=d.dark;p.visualStyle=d.visualStyle;p.c1=d.c1;p.c2=d.c2;p.designImages=[...d.images];p.banner=d.images[0]||p.banner||"";p.gallery=[...new Set([...(p.gallery||[]),...d.images.slice(1).filter(Boolean)])].slice(0,12);return p}
function updateDesignImage(p,di,slot,value){ensureDesignProposals(p);p.designProposals[di].images[slot]=value;if(p.selectedDesign===di)applyDesignProposal(p,di)}
function changeDesignControl(p,di,control,value){ensureDesignProposals(p);const d=p.designProposals[di];if(control==="font")d.font=value;if(control==="shape")d.shape=value;if(control==="hero")d.hero=value;if(control==="style")d.visualStyle=value;if(control==="dark")d.dark=value==="true";if(p.selectedDesign===di)applyDesignProposal(p,di)}
const IMAGE_PROMPTS={restaurant:"professional food photography for a Brazilian restaurant, appetizing plated dish, realistic, no text, no logos",pizza:"professional food photography of a Brazilian pizzeria pizza, melted cheese, realistic, no text, no logos",barber:"premium modern barbershop interior, realistic commercial photography, no text, no logos",salon:"modern beauty salon interior, elegant, realistic commercial photography, no text, no logos",shop:"modern retail storefront and curated products, realistic commercial photography, no text, no logos",market:"modern neighborhood grocery market with fresh products, realistic commercial photography, no text, no logos",gym:"modern fitness studio with equipment, realistic commercial photography, no text, no logos",cafe:"cozy modern coffee shop with coffee and pastries, realistic commercial photography, no text, no logos",bakery:"artisan bakery with breads and pastries, realistic commercial photography, no text, no logos",clinic:"clean modern clinic reception, professional and welcoming, realistic commercial photography, no text, no logos",hotel:"modern boutique hotel lobby, elegant and welcoming, realistic commercial photography, no text, no logos",car_repair:"clean modern automotive workshop, realistic commercial photography, no text, no logos",generic:"professional modern local business interior, realistic commercial photography, no text, no logos"};
function variantFor(p){if(p.visualVariant&&V9_VARIANTS.some(v=>v.id===p.visualVariant))return V9_VARIANTS.find(v=>v.id===p.visualVariant);let h=0;for(const c of String(p.id||p.name||""))h=(h*31+c.charCodeAt(0))>>>0;return V9_VARIANTS[h%V9_VARIANTS.length]}
const RELEVANT_STOCK={
restaurant:["https://images.unsplash.com/photo-1515003197210-e0cd71810b5f?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1547592180-85f173990554?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1555396273-367ea4eb4db5?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1414235077428-338989a2e8c0?auto=format&fit=crop&w=1200&q=85"],
pizza:["https://images.unsplash.com/photo-1574071318508-1cdbab80d002?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1593560708920-61dd98c46a4e?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1579751626657-72bc17010498?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1513104890138-7c749659a591?auto=format&fit=crop&w=1200&q=85"],
barber:["https://images.unsplash.com/photo-1621605815971-fbc98d665033?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1599351431202-1e0f0137899a?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1585747860715-2ba37e7b3c6a?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1503951914875-452162b0f3f1?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1622286342621-4bd786c2447c?auto=format&fit=crop&w=1200&q=85"],
salon:["https://images.unsplash.com/photo-1560066984-138dadb4c035?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1521590832167-7bcbfaa6381f?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1562322140-8baeececf3df?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1522337360788-8b13dee7a37e?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1487412947147-5cebf100ffc2?auto=format&fit=crop&w=1200&q=85"],
shop:["https://images.unsplash.com/photo-1441986300917-64674bd600d8?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1472851294608-062f824d29cc?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1441984904996-e0b6ba687e04?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1490481651871-ab68de25d43d?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1556742049-0cfed4f6a45d?auto=format&fit=crop&w=1200&q=85"],
pet:["https://images.unsplash.com/photo-1552053831-71594a27632d?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1517849845537-4d257902454a?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1583337130417-3346a1be7dee?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1592194996308-7b43878e84a6?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1601758228041-f3b2795255f1?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1450778869180-41d0601e046e?auto=format&fit=crop&w=1200&q=85"],
market:["https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1579113800032-c38bd7635818?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1488459716781-31db52582fe9?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1601598851547-4302969d7c6d?auto=format&fit=crop&w=1200&q=85"],
gym:["https://images.unsplash.com/photo-1534438327276-14e5300c3a48?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1571019613454-1cb2f99b2d8b?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1581009146145-b5ef050c2e1a?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1517836357463-d25dfeac3438?auto=format&fit=crop&w=1200&q=85"],
cafe:["https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1495474472287-4d71bcdd2085?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1509042239860-f550ce710b93?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1445116572660-236099ec97a0?auto=format&fit=crop&w=1200&q=85"],
bakery:["https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1549931319-a545dcf3bc73?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1555507036-ab1f4038808a?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1519864600265-abb23847ef2c?auto=format&fit=crop&w=1200&q=85"],
clinic:["https://images.unsplash.com/photo-1519494026892-80bbd2d6fd0d?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1516549655169-df83a0774514?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1538108149393-fbbd81895907?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1584982751601-97dcc096659c?auto=format&fit=crop&w=1200&q=85"],
hotel:["https://images.unsplash.com/photo-1566073771259-6a8506099945?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1564501049412-61c2a3083791?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1551882547-ff40c63fe5fa?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1582719478250-c89cae4dc85b?auto=format&fit=crop&w=1200&q=85"],
car_repair:["https://images.unsplash.com/photo-1486006920555-c77dcf18193c?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1492144534655-ae79c964c9d7?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1503376780353-7e6692767b70?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1485965120184-e220f721d03e?auto=format&fit=crop&w=1200&q=85"],
generic:["https://images.unsplash.com/photo-1497366754035-f200968a6e72?auto=format&fit=crop&w=1400&q=85","https://images.unsplash.com/photo-1497366811353-6870744d04b2?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1497366216548-37526070297c?auto=format&fit=crop&w=1200&q=85","https://images.unsplash.com/photo-1497215842964-222b430dc094?auto=format&fit=crop&w=1200&q=85"]};
function relevantImage(type,role="hero",subject=""){const k=tplKey(type),arr=RELEVANT_STOCK[k]||RELEVANT_STOCK.generic;let h=0;for(const c of String(subject||role))h=(h*31+c.charCodeAt(0))>>>0;return arr[h%arr.length]}
function aiImageURL(type,role="hero",subject=""){const k=tplKey(type),prompt=(IMAGE_PROMPTS[k]||IMAGE_PROMPTS.generic)+`, ${role} image for ${subject||k}`;return `https://gen.pollinations.ai/image/${encodeURIComponent(prompt)}?model=black-forest-labs/flux.1-schnell&width=${role==="hero"?1400:900}&height=${role==="hero"?900:700}`}
function rotateVariant(p){const i=V9_VARIANTS.findIndex(v=>v.id===variantFor(p).id),v=V9_VARIANTS[(i+1)%V9_VARIANTS.length];Object.assign(p,{visualVariant:v.id,layoutVariant:v.hero,density:v.density,btn:v.shape,font:v.font,dark:v.dark});return v}
function imagePlan(type,seed="",count=10){const base=[...(RELEVANT_STOCK[tplKey(type)]||RELEVANT_STOCK.generic)];let h=0;for(const c of String(seed))h=(h*31+c.charCodeAt(0))>>>0;const out=[];while(base.length&&out.length<count){h=(h*1664525+1013904223)>>>0;const i=h%base.length;out.push(base.splice(i,1)[0])}return out}
function rotateSiteImages(p){const pool=imagePlan(p.type,(p.id||p.name)+"-"+Date.now()+"-"+Math.random(),Math.max(20,(p.items||[]).length+8)),need=Math.max(1,(p.items||[]).length+4);const slots=pool.slice(0,need);p.banner=slots.shift()||p.banner||"";p.gallery=slots.splice(0,3);(p.items||[]).forEach((it,i)=>{it.img=slots[i]||""});p.designImages=[p.banner,...p.gallery].filter(Boolean);if(Array.isArray(p.designProposals))p.designProposals.forEach((d,di)=>{const alt=imagePlan(p.type,(p.id||p.name)+"-proposal-"+di+"-"+Date.now(),4);d.images=alt.slice(0,4)});return p}
function repairImageRepetition(p){const pool=imagePlan(p.type,p.id||p.name,20),used=new Set(),take=()=>{while(pool.length){const u=pool.shift();if(u&&!used.has(u)){used.add(u);return u}}return ""};if(!p.banner){const b=take();if(b)p.banner=b}else used.add(p.banner);if(!Array.isArray(p.gallery))p.gallery=[];p.gallery=p.gallery.map(g=>{if(!g)return"";if(used.has(g)){const n=take();return n||""}used.add(g);return g});while(p.gallery.length<3){const n=take();if(!n)break;p.gallery.push(n)}if(Array.isArray(p.items))p.items.forEach(i=>{if(!i)return;if(i.img&&used.has(i.img)){const n=take();i.img=n||""}else if(!i.img&&p.contentIsSuggested){const n=take();if(n)i.img=n}if(i.img)used.add(i.img)});return p}
function generateSuggestedItems(type,name){const k=tplKey(type);const sets={restaurant:[["Pratos","Prato executivo","","Sugestão — confirme ingredientes e preço."],["Pratos","Parmegiana","","Sugestão — confirme disponibilidade."],["Bebidas","Refrigerante","","Sugestão — confirme marcas e tamanhos."],["Sobremesas","Sobremesa da casa","","Sugestão — confirme opção do dia."]],pizza:[["Pizzas","Calabresa","","Sugestão — confirme sabor e ingredientes."],["Pizzas","Mussarela","","Sugestão — confirme sabor e ingredientes."],["Pizzas","Frango com catupiry","","Sugestão — confirme sabor e ingredientes."],["Bebidas","Refrigerante 2L","","Sugestão — confirme disponibilidade."]],barber:[["Serviços","Corte masculino","","Sugestão — confirme valor e duração."],["Serviços","Barba","","Sugestão — confirme valor e duração."],["Serviços","Corte + barba","","Sugestão — confirme valor e duração."]],salon:[["Cabelo","Corte","","Sugestão — confirme valor e duração."],["Cabelo","Escova","","Sugestão — confirme valor e duração."],["Unhas","Manicure","","Sugestão — confirme valor e duração."]],shop:[["Produtos","Produto em destaque","","Sugestão — substitua pelo produto real."],["Novidades","Lançamento","","Sugestão — substitua por um item real."],["Promoções","Oferta especial","","Sugestão — confirme preço e estoque."]],market:[["Ofertas","Oferta da semana","","Sugestão — confirme preço e validade."],["Mercearia","Arroz 5kg","","Sugestão — confirme marca e preço."],["Bebidas","Refrigerante 2L","","Sugestão — confirme marca e preço."]]};return(sets[k]||sets.shop).map(([cat,n,price,desc])=>({cat,name:n,price,desc,img:""}))}
/* ---------- utilidades ---------- */
function esc(v=""){return String(v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[c]))}
function setStatus(t,e=false){$("status").textContent=t;$("status").className="status"+(e?" error":"")}
function wa(v){if(!v)return"";if(/^https?:\/\//i.test(v))return v;let n=v.replace(/\D/g,"");if(n.length===10||n.length===11)n="55"+n;return n?"https://wa.me/"+n:""}
function ig(v){if(!v)return"";if(/^https?:\/\//i.test(v))return v;return"https://instagram.com/"+v.replace(/^@/,"")}
function distance(a,b){const R=6371,dLat=(b.lat-a.lat)*Math.PI/180,dLon=(b.lon-a.lon)*Math.PI/180,x=Math.sin(dLat/2)**2+Math.cos(a.lat*Math.PI/180)*Math.cos(b.lat*Math.PI/180)*Math.sin(dLon/2)**2;return R*2*Math.atan2(Math.sqrt(x),Math.sqrt(1-x))}
async function getJSON(url,timeout=7000){const c=new AbortController(),t=setTimeout(()=>c.abort(),timeout);try{const r=await fetch(url,{signal:c.signal,headers:{Accept:"application/json"}});if(!r.ok)throw Error("HTTP "+r.status);return await r.json()}finally{clearTimeout(t)}}
try{const im=new Image();im.onload=()=>{try{const c=document.createElement("canvas");c.width=c.height=64;c.getContext("2d").drawImage(im,0,0,64,64);logoURL=c.toDataURL("image/png")}catch{}};im.src="/logo.png"}catch{}
/* ---------- Radar: geocodificação com fallback ---------- */
async function geocode(q){
 const m=q.match(/^\s*(-?\d+\.\d+)\s*[,;]\s*(-?\d+\.\d+)\s*$/);if(m)return{lat:+m[1],lon:+m[2]};
 if(here&&q===here.label)return here;
 try{const d=await getJSON("https://nominatim.openstreetmap.org/search?"+new URLSearchParams({format:"jsonv2",limit:"1",q}),7000);if(d.length)return{lat:+d[0].lat,lon:+d[0].lon}}catch{}
 const d=await getJSON("https://photon.komoot.io/api/?"+new URLSearchParams({q,limit:"1"}),8000);const f=d.features&&d.features[0];
 if(!f)throw Error("Localização não encontrada.");return{lat:f.geometry.coordinates[1],lon:f.geometry.coordinates[0]}}
/* ---------- Radar: consulta com vários servidores (escalonados, o primeiro que responder vence) ---------- */
function overpassQuery(c,r,k){const area=`(around:${r},${c.lat},${c.lon})`,tail="out center meta 250;";
 if(k==="pizza")return`[out:json][timeout:15];nwr${area}[name][cuisine~"pizza",i];${tail}`;
 const map={restaurant:'[amenity="restaurant"]',fast_food:'[amenity="fast_food"]',shop:'[shop]',market:'[shop~"supermarket|convenience|greengrocer|butcher"]',hairdresser:'[shop~"hairdresser|barber|beauty"]',cafe:'[amenity="cafe"]',gym:'[leisure="fitness_centre"]',clinic:'[amenity="clinic"]',hotel:'[tourism="hotel"]',car_repair:'[shop="car_repair"]',bakery:'[shop="bakery"]'};
 return`[out:json][timeout:15];nwr${area}[name]${map[k]||"[name]"};${tail}`}
function queryServers(q){return new Promise((ok,bad)=>{let n=0,done=false;const cs=[];const fin=(f,v)=>{if(!done){done=true;cs.forEach(c=>c.abort());f(v)}};
 SERVERS.forEach((s,i)=>setTimeout(()=>{if(done)return;setStatus(`Consultando servidor ${i+1} de ${SERVERS.length}...`);const c=new AbortController();cs.push(c);const t=setTimeout(()=>c.abort(),15000);
  fetch(s+"?data="+encodeURIComponent(q),{signal:c.signal}).then(r=>{if(!r.ok)throw 0;return r.json()}).then(d=>{if(d.remark&&!(d.elements||[]).length)throw 0;fin(ok,d)}).catch(()=>{}).finally(()=>{clearTimeout(t);if(++n===SERVERS.length&&!done)fin(bad,Error("all"))})},i*2500));
 setTimeout(()=>fin(bad,Error("timeout")),32000)})}
/* ---------- Verificação dos estabelecimentos ---------- */
function typeOf(t,name){const s=(name+" "+(t.cuisine||"")).toLowerCase();if(s.includes("pizza"))return"pizza";if(t.amenity==="restaurant")return"restaurant";if(t.amenity==="fast_food")return"fast_food";
 if(t.shop==="hairdresser"||t.shop==="barber"||t.shop==="beauty")return(/barb/i.test(name)||t.shop==="barber")?"barber":"salon";if(t.amenity==="cafe")return"cafe";if(t.shop==="bakery")return"bakery";
 if(/supermarket|convenience|greengrocer|butcher/.test(t.shop||""))return"market";if(t.shop==="car_repair")return"car_repair";if(t.shop)return"shop";if(t.leisure==="fitness_centre")return"gym";if(t.amenity==="clinic")return"clinic";if(t.tourism==="hotel")return"hotel";return"other"}
function freshness(e,t){const d=t.check_date||t["survey:date"]||e.timestamp;if(!d)return null;const dt=new Date(d);if(isNaN(dt))return null;return{date:dt,years:(Date.now()-dt)/31557600000,confirmed:!!(t.check_date||t["survey:date"])}}
function parseBusiness(e,i,c){const t=e.tags||{},p=e.center||e;let site=t.website||t["contact:website"]||"",insta=t.instagram||t["contact:instagram"]||"";
 if(/instagram\.com/i.test(site)){insta=insta||site;site=""}
 const f=freshness(e,t);
 return{id:e.type+e.id+"-"+i,name:t.name||"",type:typeOf(t,t.name||""),phone:t.phone||t["contact:phone"]||t["contact:mobile"]||"",whatsapp:t.whatsapp||t["contact:whatsapp"]||"",instagram:insta,website:site,hours:t.opening_hours||"",
 address:[t["addr:street"],t["addr:housenumber"],t["addr:suburb"],t["addr:city"]].filter(Boolean).join(", "),lat:+p.lat,lon:+p.lon,fresh:f,distance:distance(c,{lat:+p.lat,lon:+p.lon})}}
function isValid(b){if(!b.name||!b.phone||!(b.whatsapp||b.instagram)||!Number.isFinite(b.lat))return false;if(b.fresh&&b.fresh.years>5)return false;return true}
/* ---------- Análise de design / presença digital ---------- */
function analyze(b){const n=[];let s=0;
 if(!b.website){s+=3;n.push("Sem site identificado: oportunidade de criar um site/cardápio/catálogo próprio.")}else{n.push("Site encontrado: revisar aparência, versão mobile, velocidade e botão de contato.");if(/^http:\/\//i.test(b.website)){s+=1;n.push("Site sem HTTPS (endereço http): sinal de site desatualizado.")}}
 if(!b.instagram){s+=2;n.push("Sem Instagram na base pública: presença visual não identificada.")}else n.push("Instagram encontrado: abra o perfil para avaliar identidade visual, bio, destaques e padrão das artes (a análise das imagens é manual).");
 if(!b.hours){s+=1;n.push("Horário de funcionamento não cadastrado: a plataforma pode centralizar essa informação.")}
 if(!b.address){s+=1;n.push("Endereço incompleto na base pública.")}
 if(b.fresh&&b.fresh.years>2){s+=1;n.push("Cadastro com mais de 2 anos sem revisão: confirme os dados antes de contatar.")}
 const idea={restaurant:"cardápio digital com pedido por WhatsApp",pizza:"cardápio digital com pedido por WhatsApp",fast_food:"cardápio digital com pedido por WhatsApp",barber:"página com serviços, preços e agendamento",salon:"página com serviços, galeria e agendamento",shop:"catálogo de produtos com botão de compra",market:"página de ofertas da semana"}[b.type]||"página institucional com contato";
 n.push("Sugestão de oferta: "+idea+".");return{score:s,level:s>=4?"Alta":s>=2?"Média":"Baixa",notes:n}}
/* ---------- Radar: busca ---------- */
async function search(){const q=$("location").value.trim();if(!q){setStatus("Digite uma cidade, bairro ou endereço, ou use sua localização.",true);return}
 $("search").disabled=true;$("search").textContent="⏳ Pesquisando...";
 try{setStatus("Localizando a região...");const c=await geocode(q);setStatus("Consultando servidores de mapas...");
  const d=await queryServers(overpassQuery(c,+$("radius").value,$("category").value));
  results=(d.elements||[]).map((e,i)=>parseBusiness(e,i,c)).filter(isValid).sort((a,b)=>a.distance-b.distance);render();
  setStatus(`Pronto: ${results.length} negócios qualificados (telefone + WhatsApp/Instagram + dados recentes).`)}
 catch(e){setStatus(e.message==="Localização não encontrada."?e.message:"Nenhum servidor respondeu a tempo (tentamos "+SERVERS.length+"). Tente novamente em instantes ou diminua o raio.",true)}
 finally{$("search").disabled=false;$("search").textContent="🔍 Pesquisar";if(guidedStartPending&&results.length)beginGuidedFromResults()}}
function render(){let a=results;if(filter==="website")a=a.filter(x=>!x.website);if(filter==="design")a=a.filter(x=>analyze(x).score>=2);
 $("count").textContent=results.length;$("siteOpp").textContent=results.filter(x=>!x.website).length;$("opp").textContent=results.filter(x=>analyze(x).score>=2).length;
 $("results").innerHTML=a.length?a.map(card).join(""):'<div class="panel">Nenhum negócio encontrado com os requisitos mínimos.</div>'}
function phoneDigits(v){return String(v||"").replace(/\D/g,"")}
function marketingMessage(b){const type=labels[b.type]||"negócio",op=[];if(!b.website)op.push("um site/plataforma própria");if(["restaurant","pizza","fast_food","cafe","bakery"].includes(b.type))op.push("um cardápio digital");if(["barber","salon","pet","gym","clinic","hotel","car_repair"].includes(b.type))op.push("uma estrutura de agendamento");if(!b.instagram)op.push("uma presença visual mais organizada");const focus=op.length?op.slice(0,2).join(" e "):"uma presença digital mais completa";return `Olá! Tudo bem? Encontrei a ${b.name} enquanto pesquisava ${type.toLowerCase()}s da região. Fiz uma análise inicial dos dados públicos e identifiquei uma oportunidade de melhorar ${focus}. Estou trabalhando com soluções digitais para negócios locais e gostaria de mostrar uma ideia personalizada para vocês. Posso apresentar?`}
function openMarketing(id){const b=results.find(x=>String(x.id)===String(id));if(!b)return;if(!b.whatsapp&&!b.phone){alert("Não encontrei um telefone/WhatsApp público para esta empresa.");return}const number=phoneDigits(b.whatsapp||b.phone);if(!number){alert("O telefone encontrado não parece válido para abrir uma conversa.");return}const a=analyze(b),facts=a.notes,old=document.querySelector(".marketing-modal");if(old)old.remove();const m=document.createElement("div");m.className="marketing-modal";m.innerHTML=`<div class="marketing-box"><button class="close" type="button">×</button><h2>💬 Confirmar conversa</h2><p><b>${esc(b.name)}</b> · ${esc(labels[b.type]||"Negócio")} · ${b.distance.toFixed(1)} km</p><div class="marketing-facts"><b>🔎 Análise do Radar</b><ul>${facts.slice(0,5).map(x=>`<li>${esc(x)}</li>`).join("")}</ul><small>São sinais baseados em dados públicos. Revise antes de enviar.</small></div><label>Mensagem de abordagem<textarea id="marketingText">${esc(marketingMessage(b))}</textarea></label><div class="actions"><button type="button" class="secondary cancel">Cancelar</button><button type="button" class="primary send">💬 Abrir WhatsApp</button></div></div>`;document.body.appendChild(m);m.querySelector(".close").onclick=()=>m.remove();m.querySelector(".cancel").onclick=()=>m.remove();m.querySelector(".send").onclick=()=>{const msg=m.querySelector("#marketingText").value.trim();window.open(`https://wa.me/${number}?text=${encodeURIComponent(msg)}`,"_blank","noopener");const sale=sales.find(z=>z.name===b.name);if(sale)advanceSale(sale.id,"demo",{approachPreparedAt:new Date().toISOString(),approachMessage:msg});m.remove()}}
function card(b){const a=analyze(b),cls={Alta:"b-hi",Média:"b-mid",Baixa:"b-lo"}[a.level],fr=b.fresh?`<span class="badge ${b.fresh.years<=2?"b-ok":"b-warn"}">${b.fresh.confirmed?"Confirmado":"Editado"} em ${b.fresh.date.toLocaleDateString("pt-BR")}</span>`:"";return`<article class="card"><div class="card-title"><div><h3>${esc(b.name)}</h3><span class="chip">${esc(labels[b.type])}</span> <span class="chip">${b.distance.toFixed(1)} km</span></div></div><div style="margin-top:8px">${fr}<span class="badge ${cls}">Oportunidade ${a.level}</span></div><div class="meta">📞 ${esc(b.phone)}<br>💬 ${b.whatsapp?esc(b.whatsapp):"Não encontrado"}<br>📷 ${b.instagram?esc(b.instagram):"Não encontrado"}<br>📍 ${esc(b.address||"Endereço não cadastrado")}</div><div class="links"><a href="tel:${esc(b.phone)}">Ligar</a><button data-copy="${esc(b.phone)}">Copiar telefone</button>${b.whatsapp?`<a href="${esc(wa(b.whatsapp))}" target="_blank" rel="noopener">WhatsApp</a>`:""}${b.instagram?`<a href="${esc(ig(b.instagram))}" target="_blank" rel="noopener">Instagram</a>`:""}${b.website?`<a href="${esc(b.website)}" target="_blank" rel="noopener">Site</a>`:""}</div><div class="analysis"><b>🎨 Análise de presença/design</b><ul>${a.notes.map(x=>`<li>${esc(x)}</li>`).join("")}</ul><small>O Radar não substitui sua conferência manual do perfil/site.</small></div><div class="prospect-actions"><button class="whatsapp-cta" data-marketing="${b.id}">💬 Confirmar e conversar</button><button class="create-project-btn" data-id="${b.id}">➕ Criar projeto</button><button class="ai-site-cta" data-ai-site="${b.id}">✨ Criar site com IA</button><button data-save-lead="${b.id}">🎯 Salvar como lead</button></div></article>`}
/* ---------- Modelo de plataforma ---------- */
const defaultSections=()=>Object.keys(SECTIONS).map(k=>({k,on:true}));
function sectionsForLevel(level){const base={essential:["about","items","contact"],professional:["about","items","gallery","reviews","contact","location"],complete:Object.keys(SECTIONS)};const allowed=base[level]||base.professional;return Object.keys(SECTIONS).map(k=>({k,on:allowed.includes(k)}))}
function presetFor(type){const k=tplKey(type);return PRESETS.find(p=>p.for.includes(k))||PRESETS.find(p=>p.id==="gen1")}
function autoVisualFor(p){const k=tplKey(p.type),imgs=IMAGE_BANK[k]||IMAGE_BANK.generic,map={restaurant:"heroFull",pizza:"heroFull",barber:"heroSplit",salon:"heroSplit",shop:"heroSplit",market:"heroFull",generic:"heroSplit"};return{visualStyle:p.visualStyle&&VISUAL_STYLES[p.visualStyle]?p.visualStyle:"auto",layoutVariant:p.layoutVariant&&LAYOUTS[p.layoutVariant]?p.layoutVariant:(map[k]||"heroSplit"),images:imgs}}
function fillContent(p){const T=TPL[tplKey(p.type)],pr=presetFor(p.type),v=variantFor(p);p.title=p.title||p.name;p.description=T.about(p.name);p.items=generateSuggestedItems(p.type,p.name);p.sections=sectionsForLevel(p.level||"professional");p.reviews=p.reviews||[];p.visualVariant=v.id;Object.assign(p,{c1:pr.c1,c2:pr.c2,font:v.font,dark:v.dark,visualStyle:"auto",layoutVariant:v.hero,density:v.density,btn:v.shape,contentIsSuggested:true});const imgs=imagePlan(p.type,p.name+String(p.id||""),20);p.banner=imgs.shift()||relevantImage(p.type,"hero",p.name);p.gallery=imgs.splice(0,8);p.items.forEach((it,i)=>{it.img=imgs[i]||""});seedBusinessData(p);p.designProposals=makeDesignProposals(p);p.selectedDesign=0;applyDesignProposal(p,0);repairImageRepetition(p);}
function norm(p){if(typeof p.items==="string")p.items=p.items.split(/\n+/).filter(Boolean).map(l=>{const[m,...r]=l.split(/\s[—-]\s/);return{cat:"",name:m.trim(),price:r.join(" ").replace(/^R\$\s*/,""),desc:"",img:""}});if(p.type==="hairdresser")p.type=/barb/i.test(p.name||"")?"barber":"salon";const txt=[p.name,p.category,p.description].filter(Boolean).join(" ");if(/pet shop|agro pet|petshop|produtos pet/i.test(txt))p.type="pet";const pr=presetFor(p.type||"other"),v=variantFor(p);const out=Object.assign({title:p.name,tagline:"",description:"",aboutText:"",highlights:[],faqItems:[],items:[],gallery:[],reviews:[],banner:"",btn:v.shape,level:p.level||"professional",sections:sectionsForLevel(p.level||"professional"),published:false,c1:p.color||pr.c1,c2:pr.c2,font:v.font,dark:v.dark,visualStyle:"auto",layoutVariant:v.hero,density:v.density,visualVariant:v.id,contentIsSuggested:false,modules:defaultModules(p.type),staff:[],services:[],plans:[],classes:[],rooms:[],specialties:[],designProposals:null,selectedDesign:0,designImages:[],backgroundColor:"",textColor:"",surfaceColor:"",headingSize:64,bodySize:16,headingFont:"",titleColor:"",history:[]},p);ensureBusinessData(out);ensureDesignProposals(out);applyDesignProposal(out,out.selectedDesign);return repairImageRepetition(out)}
platforms=JSON.parse(localStorage.getItem(KEY)||localStorage.getItem(OLD_KEY)||localStorage.getItem("radarPlatformsV10")||localStorage.getItem("radarPlatformsV9")||localStorage.getItem("radarPlatformsV8")||localStorage.getItem("radarPlatformsV7")||"[]").map(norm); loadSales(); try{const saved=JSON.parse(localStorage.getItem("radarProspectionLocationV14")||"null");if(saved&&saved.lat&&saved.lon)here=saved}catch{}
function loadSales(){try{sales=JSON.parse(localStorage.getItem(SALES_KEY)||"[]");if(!Array.isArray(sales))sales=[]}catch{sales=[]}}
function collectRadarLocalData(){
  const data={};
  for(let i=0;i<localStorage.length;i++){
    const key=localStorage.key(i);
    if(!key || !key.startsWith("radar") || key===KEY || key===SALES_KEY || key.startsWith("radarAdmin")) continue;
    const value=localStorage.getItem(key);
    if(value!==null) data[key]=value;
  }
  return data;
}
async function persistServerState(){
  const run=async()=>{
    try{
      const clientData=collectRadarLocalData();
      const r=await fetch("/api/state",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({sales,platforms,clientData})});
      const d=await r.json().catch(()=>({}));
      if(!r.ok||!d?.ok)throw new Error(d?.error||`Falha HTTP ${r.status} ao salvar no servidor.`);
      serverSyncReady=true;
      return true;
    }catch(e){serverSyncReady=false;console.warn("Falha ao sincronizar Radar:",e.message);return false}
  };
  const pending=serverPersistQueue.then(run,run);
  serverPersistQueue=pending.then(()=>undefined,()=>undefined);
  return pending;
}
async function publishPublicRegistry(p,trigger="manual"){
  if(!p?.id)return false;
  try{
    const clean=norm(JSON.parse(JSON.stringify(p)));
     const r=await fetch(`/api/public-sites/${encodeURIComponent(String(p.id))}`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({platform:clean,html:fullDoc(clean),trigger})});
    if(!r.ok)return false;
    const check=await fetch(`/api/site/${encodeURIComponent(String(p.id))}`,{cache:"no-store"});
    const d=await check.json().catch(()=>({}));
    return check.ok&&!!d?.platform;
  }catch{return false}
}
async function syncServerState(){
  try{
    const r=await fetch("/api/state",{cache:"no-store"});
    if(!r.ok)throw new Error("Não foi possível carregar os projetos do servidor.");
    const d=await r.json();if(!d?.state)throw new Error("Resposta de armazenamento inválida.");
    const st=d.state;
    // O servidor é a fonte compartilhada. Chaves locais ainda não existentes no
    // servidor são preservadas para migrar dados de versões anteriores.
    const remoteHasData=(Array.isArray(st.sales)&&st.sales.length)||(Array.isArray(st.platforms)&&st.platforms.length);
    const localHasData=sales.length||platforms.length;
    const mergeRecords=(localRows,remoteRows)=>{
      const byId=new Map(),remoteById=new Map();let changed=false;
      for(const item of (Array.isArray(remoteRows)?remoteRows:[])) if(item&&item.id!==undefined){byId.set(String(item.id),item);remoteById.set(String(item.id),item)}
      for(const item of (Array.isArray(localRows)?localRows:[])) if(item&&item.id!==undefined){
        const id=String(item.id),remote=remoteById.get(id);
        if(!remote){byId.set(id,item);changed=true;continue}
        const localTime=Date.parse(item.updatedAt||item.createdAt||0)||0;
        const remoteTime=Date.parse(remote.updatedAt||remote.createdAt||0)||0;
        if(localTime>remoteTime){byId.set(id,item);changed=true}
      }
      return {rows:[...byId.values()],changed};
    };
    if(remoteHasData){
      const mergedSales=mergeRecords(sales,st.sales),mergedPlatforms=mergeRecords(platforms,st.platforms);
      sales=mergedSales.rows;
      platforms=mergedPlatforms.rows.map(norm);
      if(mergedSales.changed || mergedPlatforms.changed){
        const merged=await fetch("/api/state",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({sales,platforms})});
        if(!merged.ok)throw new Error("Não foi possível preservar todos os registros locais durante a sincronização.");
      }
    }
    const remoteLocal=st.clientData&&typeof st.clientData==="object"?st.clientData:{};
    const localLocal=collectRadarLocalData();
    const mergedLocal={...localLocal,...remoteLocal};
    for(const [key,value] of Object.entries(mergedLocal)){
      try{localStorage.setItem(key,String(value))}catch(err){console.warn("Não foi possível restaurar a chave local",key,err.message)}
    }
    // Se o banco ainda não possui dados centrais, migrar o conteúdo local sem
    // substituir os dados remotos já existentes.
    if(!remoteHasData&&localHasData){
      const migrated=await fetch("/api/state",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({sales,platforms,clientData:mergedLocal})});
      if(!migrated.ok)throw new Error("O banco remoto está vazio e a migração dos dados locais falhou.");
    }else if(Object.keys(localLocal).some(k=>!(k in remoteLocal))){
      const migrated=await fetch("/api/state",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({clientData:mergedLocal})});
      if(!migrated.ok)throw new Error("Não foi possível migrar todos os dados locais para o servidor.");
    }
    if(data.approvalToken)url=`${url}?aprovacao=${encodeURIComponent(data.approvalToken)}`;
  sale.publishedUrl=url;
  localStorage.setItem(SALES_KEY,JSON.stringify(sales));
    localStorage.setItem(KEY,JSON.stringify(platforms));
    serverSyncReady=true;renderPlatforms();renderServiceCentral();renderSalesPipeline();if(typeof loadPublishingPanel==="function"&&!window.__RADAR_CUSTOM_SITE_ID__)loadPublishingPanel();if(typeof loadLeads==="function"&&!window.__RADAR_CUSTOM_SITE_ID__)loadLeads();if(typeof loadCentral==="function"&&!window.__RADAR_CUSTOM_SITE_ID__)loadCentral();
    return true;
  }catch(e){serverSyncReady=false;console.warn("Sincronização do Radar:",e.message);return false}
}
let radarLocalSaveTimer=null;
const radarNativeSetItem=Storage.prototype.setItem;
Storage.prototype.setItem=function(key,value){
  radarNativeSetItem.call(this,key,value);
  if(this===localStorage && typeof key==="string" && key.startsWith("radar") && !key.startsWith("radarAdmin") && key!==KEY && key!==SALES_KEY && serverSyncReady){
    clearTimeout(radarLocalSaveTimer);
    radarLocalSaveTimer=setTimeout(()=>persistServerState(),900);
  }
};
function saveSales(){localStorage.setItem(SALES_KEY,JSON.stringify(sales));renderSalesPipeline();persistServerState()}
function stageIndex(id){return Math.max(0,SALES_STAGES.findIndex(s=>s.id===id))}
function saleForBusiness(b){if(!b)return null;let x=sales.find(s=>String(s.businessId)===String(b.id)||String(s.name)===String(b.name));if(!x){x={id:crypto.randomUUID(),businessId:b.id,name:b.name,type:b.type,phone:b.phone,whatsapp:b.whatsapp,instagram:b.instagram,address:b.address,stage:"analyze",createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),service:null,price:0,domain:"",paymentStatus:"pending",publishedUrl:"",notes:"",analysis:analyze(b)};sales.push(x);saveSales()}return x}
function advanceSale(id,next,extra={}){const x=sales.find(s=>String(s.id)===String(id));if(!x)return;x.stage=next;Object.assign(x,extra,{updatedAt:new Date().toISOString()});saveSales()}
function salePlatform(s){return platforms.find(p=>String(p.id)===String(s.platformId||s.businessId)||p.name===s.name)}
function beginGuidedFromResults(){guidedStartPending=false;if(!results.length){setStatus("Não encontrei empresas válidas nesta pesquisa. Tente ampliar o raio ou mudar a categoria.",true);return}const fresh=results.filter(b=>!sales.some(s=>s.name===b.name));const pool=fresh.length?fresh:results;const chosen=pool.slice().sort((a,b)=>analyze(b).score-analyze(a).score||a.distance-b.distance)[0];if(!chosen)return;const sale=saleForBusiness(chosen);sale.stage="analyze";sale.analysis=analyze(chosen);sale.selectedBusiness={id:chosen.id,name:chosen.name,type:chosen.type,phone:chosen.phone,whatsapp:chosen.whatsapp,instagram:chosen.instagram,address:chosen.address,distance:chosen.distance,website:chosen.website||""};sale.updatedAt=new Date().toISOString();saveSales();renderSalesPipeline();document.getElementById("salesPipeline")?.scrollIntoView({behavior:"smooth",block:"start"})}
function startGuided(){if(!$("location").value.trim()&&here)$("location").value=here.label||`${here.lat}, ${here.lon}`;if(!$("location").value.trim()){guidedStartPending=false;setStatus("Informe uma localização ou use o botão de localização antes de começar.",true);return}guidedStartPending=true;search()}
function guidedAction(s){
 const idx=stageIndex(s.stage),p=salePlatform(s);
 if(s.stage==="find")return `<button class="primary" data-guided="start">🔎 Encontrar empresa próxima</button>`;
 if(s.stage==="analyze")return `<button class="primary" data-guided="analyze" data-sale="${esc(s.id)}">📊 Confirmar análise e continuar</button>`;
 if(s.stage==="approach")return `<button class="primary" data-guided="approach" data-sale="${esc(s.id)}">💬 Preparar abordagem no WhatsApp</button>`;
 if(s.stage==="demo")return p?`<button class="primary" data-send-demo="${esc(p.id)}">📨 Enviar demonstração ao cliente</button><button class="secondary" data-adm="${esc(p.id)}">⚙️ Editar demonstração</button>`:`<button class="primary" data-guided="create" data-sale="${esc(s.id)}">🎨 Criar demonstração do site</button>`;
 if(s.stage==="preview")return `<div class="guided-result"><b>${s.demoViewedAt?"👁️ Cliente abriu a demonstração":"📨 Demonstração enviada"}</b><p>${s.demoViewedAt?"Aguardando aprovação explícita do cliente.":"O link foi preparado. Quando o cliente abrir, o Radar registrará a visita."}</p><button class="secondary" data-demo-status="${esc(s.id)}">↻ Atualizar status da demonstração</button></div>`;
 if(s.stage==="approved")return `<div class="guided-result"><b>✅ Aprovação registrada</b><p>O próximo passo é preparar o orçamento e o pagamento. Essa integração ficará para a próxima fase.</p></div>`;
 return `<div class="guided-result"><b>${SALES_STAGES[idx].icon} ${esc(SALES_STAGES[idx].label)}</b><p>Esta etapa fica registrada no cadastro comercial. As automações de pagamento, publicação, domínio e manutenção serão implementadas na próxima fase.</p></div>`;
}
function renderSalesPipeline(){
 const mount=$("salesPipeline");if(!mount)return;
 const current=sales.slice().sort((a,b)=>new Date(b.updatedAt||b.createdAt)-new Date(a.updatedAt||a.createdAt))[0];
 if(!current){mount.innerHTML=`<div class="guided-head"><span class="eyebrow-ui">ASSISTENTE COMERCIAL V21.20.7</span><h2>🚀 Vamos encontrar seu próximo cliente</h2><p>O Radar escolhe uma empresa próxima com bons sinais comerciais, analisa a oportunidade e conduz você por uma etapa de cada vez.</p><button class="primary guided-start" data-guided="start">▶ Começar passo a passo</button><p class="guided-foot">Se ainda não houver resultados, o Radar usará a localização/categoria acima para pesquisar primeiro.</p></div>`;return}
 const idx=stageIndex(current.stage),stage=SALES_STAGES[idx],a=current.analysis||{},notes=(a.notes||[]).slice(0,4);
 mount.innerHTML=`<div class="guided-head"><div class="guided-top"><div><span class="eyebrow-ui">ASSISTENTE COMERCIAL V21.20.7</span><h2>🚀 Seu próximo passo</h2></div><button class="secondary" data-guided="start">＋ Novo cliente</button></div><div class="guided-progress"><span>Etapa ${idx+1} de ${SALES_STAGES.length}</span><div><i style="width:${Math.round((idx+1)/SALES_STAGES.length*100)}%"></i></div></div><article class="guided-step"><span class="guided-icon">${stage.icon}</span><div class="guided-main"><small>ETAPA ATUAL</small><h3>${esc(stage.label)}</h3><h4>${esc(current.name)}</h4><p>${guidedDescription(current.stage)}</p>${current.stage==="analyze"?`<div class="guided-facts"><b>Oportunidade: ${esc(a.level||"Em análise")} ${a.score!==undefined?`· ${a.score}/4`:""}</b><ul>${notes.map(n=>`<li>${esc(n)}</li>`).join("")}</ul></div>`:""}${current.stage==="preview"?`<div class="guided-facts"><b>Estado da demonstração</b><p>Enviada: ${current.demoSentAt?new Date(current.demoSentAt).toLocaleString("pt-BR"):"não registrado"}<br>Visualizada: ${current.demoViewedAt?new Date(current.demoViewedAt).toLocaleString("pt-BR"):"ainda não"}<br>Aprovada: ${current.approvedAt?new Date(current.approvedAt).toLocaleString("pt-BR"):"aguardando cliente"}</p></div>`:""}<div class="guided-actions">${guidedAction(current)}</div><small class="guided-note">${serverSyncReady?"Cadastro sincronizado com o servidor.":"Salvando localmente e tentando sincronizar com o servidor."}</small></div></article><div class="guided-bottom"><b>Cliente acompanhado</b><span>${esc(labels[current.type]||"Negócio")} · ${esc(current.service||"Serviço ainda não escolhido")}</span><button class="secondary" data-guided="details" data-sale="${esc(current.id)}">Ver cadastro e histórico</button>${sales.length>1?`<label>Outro cliente<select id="guidedClientSelect">${sales.map(s=>`<option value="${esc(s.id)}" ${s.id===current.id?"selected":""}>${esc(s.name)} — ${esc(SALES_STAGES[stageIndex(s.stage)].label)}</option>`).join("")}</select></label>`:""}</div></div>`;
 const sel=mount.querySelector("#guidedClientSelect");if(sel)sel.onchange=()=>{const s=sales.find(x=>x.id===sel.value);if(s){sales=[...sales.filter(x=>x.id!==s.id),s];renderSalesPipeline()}};
}
function guidedDescription(id){return ({find:"Vou procurar empresas próximas e priorizar sinais de oportunidade comercial.",analyze:"Revise os sinais encontrados e confirme se faz sentido abordar esta empresa.",approach:"O Radar prepara uma mensagem personalizada. Você revisa antes de abrir o WhatsApp.",demo:"Crie e revise uma demonstração personalizada antes de enviá-la ao cliente.",preview:"A demonstração foi compartilhada. O Radar registra visita e aprovação explícita quando o cliente interage com a página.",approved:"A aprovação do cliente foi registrada. Confira o escopo antes de seguir para pagamento.",paid:"O estado do pagamento está no cadastro comercial. A confirmação automática real será integrada na próxima fase.",production:"O projeto está registrado para produção; publicação automática ainda não foi ativada.",published:"O site está registrado como publicado. A conexão real de hospedagem será integrada na próxima fase.",domain:"A conexão de domínio será tratada na fase de publicação e infraestrutura.",maintenance:"O cliente está na etapa de manutenção; os testes automáticos serão adicionados na próxima fase.",renewal:"A renovação fica registrada para acompanhamento comercial."})[id]||"Continue o processo comercial."}
function save({sync=true}={}){localStorage.setItem(KEY,JSON.stringify(platforms));renderPlatforms();renderServiceCentral();renderSalesPipeline();return sync?persistServerState():Promise.resolve(true)}
function createPlatform(b){const p=norm({id:crypto.randomUUID(),name:b.name,type:b.type,phone:b.phone,whatsapp:b.whatsapp,instagram:b.instagram,address:b.address,createdAt:new Date().toISOString(),level:"professional",visualStyle:"auto"});fillContent(p);platforms.push(p);save();const sale=saleForBusiness(b);advanceSale(sale.id,"demo",{service:"Site profissional",businessId:p.id,price:sale.price||0});openEditor(p,"adm")}
function createProjectFor(b){if(b){const sale=saleForBusiness(b);advanceSale(sale.id,"demo",{service:"Projeto"})}openProjectChooser(b||null)}
function openProjectChooser(b){const d=$("projectDialog"),ctx=$("projectContext"),mount=$("projectOptions");if(!d||!mount)return;const context=b||platforms[0]||null;ctx.textContent=context?`Negócio em foco: ${context.name} · escolha o que deseja criar.`:"Nenhum negócio selecionado. Você poderá escolher um negócio existente ao abrir a ferramenta.";const opts=[
 ["site","🌐","Site profissional","Designer original, ADM, prévia, publicação e site completo.","site"],
 ["social","📱","Redes sociais","Posts, Stories, legendas, hashtags, bio e calendário.","social"],
 ["whatsapp","💬","WhatsApp Business","Perfil, mensagens, respostas rápidas e menu de atendimento.","whatsapp"],
 ["photos","📸","Fotos comerciais","Organize, corte e prepare imagens para site, catálogo e redes.","photos"],
 ["catalog","📋","Catálogo / Cardápio","Produtos, serviços, preços, fotos, categorias e promoções.","catalog"],
 ["booking","📅","Agendamento / Reservas","Estrutura de serviços, profissionais e horários para o negócio.","booking"],
 ["marketing","📈","Marketing / CRM","Leads, oportunidades, mensagens e acompanhamento comercial.","marketing"]
 ];mount.innerHTML=opts.map(o=>`<button class="project-option" data-project="${o[0]}"><span class="project-option-icon">${o[1]}</span><span><b>${o[2]}</b><small>${o[3]}</small></span><span class="project-arrow">›</span></button>`).join("");d.dataset.businessId=context?.id||"";d.showModal()}
function projectBusiness(dialog){const id=dialog?.dataset?.businessId;if(id){return results.find(x=>x.id===id)||platforms.find(x=>x.id===id)||null}return platforms[0]||null}

/* ---------- Renderização do site do cliente ---------- */
function money(v){v=String(v||"").trim();return v?(/^R\$/i.test(v)?v:"R$ "+v):""}
function siteCSS(p){const v=variantFor(p);const headingFont=FONTS.includes(p.headingFont)?p.headingFont:(p.font||"system-ui");const r={pill:"999px",round:"12px",square:"2px"}[p.btn||v.shape]||"999px";const dark=p.dark,accent=p.c1||"#d89b3d",second=p.c2||"#191919",pageBg=p.backgroundColor||(dark?"#0b0b0d":"#f5f2ed"),textColor=p.textColor||(dark?"#f5f2ec":"#171717"),surfaceColor=p.surfaceColor||(dark?"#151518":"#ffffff"),headingSize=Math.max(32,Math.min(88,Number(p.headingSize)||64)),bodySize=Math.max(12,Math.min(24,Number(p.bodySize)||16));const max=p.level==="complete"?1240:p.level==="professional"?1160:980;const gap=p.density==="compact"?12:18;const heroMin=v.id==="clean"?560:v.id==="bold"?700:650;const radius=v.id==="square"?2:v.id==="luxe"?24:14;const imageRadius={square:"0px",round:"14px",pill:"28px"}[p.imageShape||"round"]||"14px";return`*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:${pageBg};color:${textColor}}.site{--c1:${accent};--c2:${second};--surface:${surfaceColor};--muted:${dark?"#b7b1a8":"#666"};font-family:${p.font},system-ui,sans-serif;font-size:${bodySize}px;line-height:1.55;min-height:100vh;color:${textColor}}.site *{box-sizing:border-box}.nav{position:sticky;top:0;z-index:10;background:${dark?"rgba(8,8,9,.86)":"rgba(255,255,255,.9)"};backdrop-filter:blur(14px);padding:15px clamp(18px,5vw,70px);display:flex;align-items:center;gap:22px;border-bottom:1px solid rgba(128,128,128,.18)}.nav a{color:${dark?"#fff":"#111"};text-decoration:none;font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:.05em}.nav .brand{margin-right:auto;font-size:19px;text-transform:none;letter-spacing:0}.nav .btn{color:#fff}.hero{min-height:${heroMin}px;display:flex;align-items:center;background-size:cover;background-position:${Math.max(0,Math.min(100,Number(p.bannerPositionX)||50))}% ${Math.max(0,Math.min(100,Number(p.bannerPositionY)||50))}%;color:#fff;position:relative}.hero:before{content:"";position:absolute;inset:0;background:linear-gradient(90deg,rgba(0,0,0,.82),rgba(0,0,0,.38) 62%,rgba(0,0,0,.1))}.hero-content{position:relative;z-index:1;max-width:${max}px;width:100%;margin:auto;padding:80px clamp(20px,6vw,80px)}.hero.center{text-align:center;justify-content:center}.hero.center .hero-content{max-width:850px}.hero.editorial{align-items:flex-end}.hero h1{font-family:${headingFont},system-ui,sans-serif;font-size:clamp(${Math.round(headingSize*.72)}px,7vw,${Math.round(headingSize*1.44)}px);line-height:.94;letter-spacing:-.045em;margin:14px 0;max-width:900px;transform:translate(${Math.max(-180,Math.min(180,Number(p.titleOffsetX)||0))}px,${Math.max(-140,Math.min(140,Number(p.titleOffsetY)||0))}px);text-align:${p.heroTextAlign||"left"};color:${p.titleColor||"#ffffff"}}.hero p{font-size:clamp(${Math.max(13,Math.round(bodySize*.94))}px,1.7vw,${Math.min(26,Math.round(bodySize*1.25))}px);max-width:680px;color:rgba(255,255,255,.85);margin:0 0 25px;transform:translate(${Math.max(-180,Math.min(180,Number(p.descriptionOffsetX)||0))}px,${Math.max(-140,Math.min(140,Number(p.descriptionOffsetY)||0))}px);text-align:${p.heroTextAlign||"left"};color:${p.descriptionColor||"rgba(255,255,255,.85)"}}.eyebrow{display:inline-block;text-transform:uppercase;letter-spacing:.18em;font-size:11px;color:${accent};font-weight:900}.hero-actions{display:flex;gap:8px;flex-wrap:wrap}.btn{display:inline-flex;align-items:center;justify-content:center;background:${accent};color:#fff!important;padding:12px 20px;text-decoration:none;font-weight:900;border-radius:${r};margin:4px;border:1px solid transparent}.btn.o{background:transparent;border-color:rgba(255,255,255,.75)}.wrap{max-width:${max}px;margin:auto;padding:20px clamp(18px,4vw,45px) 80px}.site section{padding:65px 0}.site section.alt{background:${surfaceColor};margin-left:-45px;margin-right:-45px;padding-left:45px;padding-right:45px}.site h2{font-family:${headingFont},system-ui,sans-serif;font-size:clamp(${Math.round(headingSize*.48)}px,4vw,${Math.round(headingSize*.82)}px);line-height:1;letter-spacing:-.035em;margin:8px 0 25px}.kicker{font-size:11px;text-transform:uppercase;letter-spacing:.18em;font-weight:900;color:${accent}}.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:${gap}px}.it{display:flex;gap:14px;padding:0;border:1px solid rgba(128,128,128,.15);background:${surfaceColor};border-radius:${radius}px;overflow:hidden;margin:0}.it img{width:150px;height:150px;object-fit:cover}.it div{padding:16px;flex:1}.it small{opacity:.72}.pr{font-weight:900;color:${accent};white-space:nowrap;padding:16px}.gal{display:grid;grid-template-columns:1.4fr .8fr .8fr;grid-auto-rows:220px;gap:10px}.gal img{width:100%;height:100%;object-fit:cover;border-radius:${imageRadius}}.menu-item img{width:100%;height:190px;object-fit:cover;border-radius:${imageRadius}}.menu-item,.menu-item *{font-family:inherit}.site p,.site li,.site label,.site input,.site textarea{font-size:inherit}.feature img,.story img{border-radius:${imageRadius}}.gal img:first-child{grid-row:span 2}.rv,.feature,.faq{padding:22px;border-radius:15px;background:${surfaceColor};border:1px solid rgba(128,128,128,.14);margin:0}.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:16px}.feature img{width:100%;aspect-ratio:1.1;object-fit:cover;border-radius:${imageRadius}}.story{display:grid;grid-template-columns:1fr 1fr;gap:35px;align-items:center}.story img{width:100%;aspect-ratio:1.1;object-fit:cover;border-radius:${imageRadius}}.promo{padding:35px;border-radius:18px;background:linear-gradient(110deg,${accent},${second});color:#fff;display:flex;align-items:center;justify-content:space-between;gap:20px}.promo h2{margin:0;color:#fff}.contact{display:grid;grid-template-columns:1fr 1fr;gap:25px;padding:35px;border-radius:18px;background:${second};color:#fff}.site footer{padding:45px clamp(20px,5vw,70px);background:${dark?"#050506":"#111"};color:#fff;display:grid;grid-template-columns:1.5fr 1fr 1fr 1fr;gap:25px}.site footer h4{color:${accent};margin:0 0 8px}.site footer p,.site footer a{color:#aaa;font-size:12px}.wm{position:fixed;right:8px;bottom:8px;width:20px;height:20px;opacity:.25;pointer-events:none;border-radius:4px}.wordmark{font-weight:950;letter-spacing:-.045em;text-wrap:balance}.nav .wordmark{font-size:20px}.site a{text-underline-offset:3px}.cart-widget{position:fixed;right:18px;bottom:18px;z-index:1000}.cart-toggle{border:0;border-radius:999px;background:var(--c1);color:#fff;padding:14px 18px;font-weight:900;box-shadow:0 8px 28px #0003;cursor:pointer}.cart-toggle span{display:inline-grid;place-items:center;min-width:24px;height:24px;margin-left:6px;border-radius:99px;background:#fff;color:#111}.cart-panel{width:min(390px,calc(100vw - 28px));max-height:75vh;overflow:auto;margin-top:8px;padding:18px;border:1px solid rgba(128,128,128,.25);border-radius:18px;background:${surfaceColor};color:${textColor};box-shadow:0 12px 40px #0004}.cart-panel[hidden]{display:none}.cart-line{display:grid;grid-template-columns:1fr auto 28px;gap:8px;align-items:center;padding:8px 0;border-bottom:1px solid rgba(128,128,128,.2)}.cart-line button{border:0;border-radius:50%;font-size:18px;cursor:pointer}.cart-total{display:flex;justify-content:space-between;padding:14px 0;font-size:1.1em}.cart-panel label{display:grid;gap:5px}.cart-panel textarea{width:100%;min-height:64px;padding:9px;border:1px solid #9995;border-radius:8px}.cart-pay{display:grid;gap:8px;margin:10px 0;padding:12px;border:1px solid rgba(128,128,128,.3);border-radius:12px}.cart-pay[hidden]{display:none}.cart-pay legend,.cart-pay-title{font-weight:800}.cart-pay label{display:flex;align-items:center;gap:8px;font-size:15px}.cart-pay input[type=radio]{width:20px;height:20px}.cart-pix-result{display:grid;gap:8px;text-align:center}.cart-pix-result[hidden]{display:none}.cart-pix-result img{width:min(240px,80%);margin:auto;background:#fff;padding:8px;border-radius:12px}.cart-pix-result textarea{width:100%;min-height:64px;padding:9px;border:1px solid #9995;border-radius:8px;font-size:13px}.cart-panel input[type=email]{width:100%;padding:10px;border:1px solid #9995;border-radius:8px;font-size:16px}.cart-add{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.cart-add label{display:flex;align-items:center;gap:4px;font-size:12px}.cart-add input{width:48px;padding:8px;border-radius:8px;border:1px solid #9997}.image-change-control{display:inline-flex;align-items:center;gap:8px;padding:8px 10px;border-radius:9px;cursor:pointer}.image-change-control input{max-width:190px}.booking-open{cursor:pointer;font:inherit;border:0}.booking-cta-card{background:linear-gradient(120deg,${accent},${second});color:#fff;border-radius:22px;padding:clamp(26px,5vw,44px);display:flex;flex-direction:column;align-items:flex-start;gap:14px;box-shadow:0 18px 44px rgba(0,0,0,.18)}.booking-cta-card .kicker{color:#fff;opacity:.85}.booking-cta-card h2{color:#fff;margin:0}.booking-cta-card p{margin:0;max-width:560px;opacity:.92;font-size:17px}.booking-cta-btn{display:inline-flex;align-items:center;justify-content:center;gap:10px;background:#fff;color:${second};border:0;cursor:pointer;font:inherit;font-size:19px;font-weight:900;min-height:64px;padding:16px 34px;border-radius:${r};box-shadow:0 10px 26px rgba(0,0,0,.25);touch-action:manipulation}.booking-cta-btn:hover,.booking-cta-btn:focus-visible{filter:brightness(.96);outline:3px solid rgba(255,255,255,.55);outline-offset:2px}.booking-cta-note{font-size:13px;opacity:.85}@media(max-width:620px){.booking-cta-btn{width:100%;font-size:18px}}.booking-form{display:grid;gap:14px;max-width:640px}.booking-form input,.booking-form select,.booking-form textarea{width:100%;min-height:56px;padding:14px 16px;font:inherit;font-size:16px;border:1px solid rgba(128,128,128,.4);border-radius:12px;background:${surfaceColor};color:${textColor}}.booking-form textarea{min-height:110px}.booking-form .btn{min-height:58px;font-size:17px;cursor:pointer;border:0}.booking-dialog{position:fixed;inset:0;z-index:9999;background:${pageBg};color:${textColor};overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:18px 14px 48px;display:none}.booking-dialog.open{display:block}.booking-sheet{max-width:680px;margin:0 auto;background:${surfaceColor};border:1px solid rgba(128,128,128,.22);border-radius:22px;padding:clamp(20px,4vw,36px);box-shadow:0 20px 50px rgba(0,0,0,.16)}.booking-brand{text-align:center;text-transform:uppercase;letter-spacing:.16em;font-size:12px;font-weight:900;color:${accent};margin:0 0 6px}.booking-heading{text-align:center;font-size:clamp(26px,5vw,38px);line-height:1.15;font-weight:850;letter-spacing:-.02em;margin:6px auto 8px;max-width:560px}.booking-sub{text-align:center;opacity:.75;margin:0 auto 26px;max-width:520px;font-size:16px}.booking-form-public{display:grid;gap:18px}.booking-field{display:grid;gap:7px}.booking-field>span{font-size:14px;font-weight:800}.booking-form-public input,.booking-form-public select,.booking-form-public textarea{width:100%;min-height:58px;border:1.5px solid rgba(128,128,128,.45);background:${surfaceColor};padding:14px 16px;color:${textColor};font:inherit;font-size:16px;border-radius:12px}.booking-form-public input:focus,.booking-form-public select:focus,.booking-form-public textarea:focus{outline:3px solid ${accent}55;border-color:${accent}}.booking-form-public textarea{min-height:110px;resize:vertical}.booking-two{display:grid;grid-template-columns:1fr 1fr;gap:14px}@media(max-width:560px){.booking-two{grid-template-columns:1fr}}.booking-form-public .booking-submit{background:${accent};color:#fff;border:0;min-height:64px;padding:16px;font:inherit;font-size:18px;font-weight:900;border-radius:${r};cursor:pointer;box-shadow:0 12px 28px rgba(0,0,0,.2);touch-action:manipulation}.booking-close{display:flex;justify-content:flex-start;margin:0 0 14px}.booking-close button{border:1.5px solid rgba(128,128,128,.45);background:transparent;color:inherit;padding:12px 18px;min-height:48px;border-radius:999px;font:inherit;font-size:15px;font-weight:800;cursor:pointer}.booking-consent{display:flex;align-items:flex-start;gap:10px;font-size:14px;line-height:1.5}.booking-consent input{width:22px;height:22px;min-height:0;margin-top:2px;flex:0 0 auto}.booking-status{padding:14px 16px;border-radius:12px;background:rgba(128,128,128,.14);font-size:15px;display:none}.booking-status.show{display:block}.booking-submit:disabled{opacity:.6;cursor:wait}.site a:focus-visible,.site button:focus-visible,.site input:focus-visible,.site select:focus-visible,.site textarea:focus-visible{outline:3px solid ${accent};outline-offset:2px}.booking-note{font-size:13px;opacity:.7;text-align:center;margin:0}.editor-item-thumb{width:68px;height:54px;object-fit:cover;border-radius:8px}.@media(max-width:900px){.cards{grid-template-columns:repeat(2,1fr)}.story,.contact{grid-template-columns:1fr}.site section.alt{margin-left:-18px;margin-right:-18px;padding-left:18px;padding-right:18px}.site footer{grid-template-columns:1fr 1fr}}@media(max-width:620px){.nav a:not(.brand){display:none}.hero{min-height:590px}.hero h1{font-size:${Math.round(headingSize*.75)}px}.cards{grid-template-columns:1fr}.gal{grid-template-columns:1fr 1fr;grid-auto-rows:170px}.gal img:first-child{grid-row:span 1}.it{display:block}.it img{width:100%;height:180px}.contact,.site footer{grid-template-columns:1fr}.promo{display:block}}`}

function bookingSection(p){
 if(!moduleOn(p,"booking"))return "";
 return '<section id="agendamento"><div class="booking-cta-card"><span class="kicker">Agendamento</span><h2>Escolha como você quer ser atendido.</h2><p>Toque no botão abaixo, escolha o serviço, o profissional, a data e o horário. Leva menos de um minuto.</p><button type="button" class="booking-cta-btn" data-open-booking="1">📅 Agendar atendimento</button><span class="booking-cta-note">A confirmação final depende da disponibilidade real do estabelecimento.</span></div></section>';
}
function reservationSection(p){
 if(!moduleOn(p,"reservations"))return "";
 return '<section id="reserva"><div class="booking-cta-card"><span class="kicker">Reservas</span><h2>Reserve sua mesa.</h2><p>Toque no botão abaixo e informe data, horário e quantidade de pessoas.</p><button type="button" class="booking-cta-btn" data-open-booking="1">🍽️ Fazer reserva</button><span class="booking-cta-note">A confirmação é feita pelo estabelecimento.</span></div></section>';
}
function orderSection(p){
 if(!moduleOn(p,"orders")&&!moduleOn(p,"delivery"))return "";
 return '<section id="pedido"><div class="promo"><div><span class="kicker" style="color:#fff">Pedido</span><h2>Escolha um item e peça pelo WhatsApp.</h2><p>O Radar monta a mensagem automaticamente com o item escolhido.</p></div>'+
   (p.whatsapp?'<a class="btn" href="'+esc(wa(p.whatsapp))+'" target="_blank">Abrir WhatsApp</a>':"")+'</div></section>';
}
function specializedSections(p){
 const k=p.type,out=[];
 if(["barber","salon","pet","car_repair"].includes(k))out.push(bookingSection(p));
 if(["restaurant","pizza"].includes(k))out.push(reservationSection(p));
 if(["restaurant","pizza","fast_food","cafe","bakery","shop","market","pet"].includes(k))out.push(orderSection(p));
 if(k==="gym"&&moduleOn(p,"plans"))out.push('<section id="planos"><span class="kicker">Planos</span><h2>Escolha seu plano.</h2><div class="cards">'+(p.plans||[]).map(function(x){return '<article class="feature"><h3>'+esc(x.name)+'</h3><strong class="pr">'+esc(money(x.price))+'</strong><p>'+esc(x.desc||"")+'</p>'+(p.whatsapp?'<a class="btn" href="'+esc(wa(p.whatsapp))+'?text='+encodeURIComponent("Olá! Quero saber mais sobre o plano "+x.name+" da "+p.name+".")+'" target="_blank">Tenho interesse</a>':"")+'</article>'}).join("")+'</div></section>');
 if(k==="gym"&&moduleOn(p,"classes"))out.push('<section id="aulas" class="alt"><span class="kicker">Horários</span><h2>Aulas e modalidades</h2><div class="cards">'+(p.classes||[]).map(function(x){return '<article class="feature"><h3>'+esc(x.name)+'</h3><p>'+esc(x.days||"")+' '+esc(x.time||"")+'</p><small>'+esc(x.desc||"")+'</small></article>'}).join("")+'</div></section>');
 if(k==="clinic"&&moduleOn(p,"specialties"))out.push('<section id="especialidades"><span class="kicker">Atendimento</span><h2>Especialidades e serviços</h2><div class="cards">'+(p.specialties||[]).map(function(x){return '<article class="feature"><h3>'+esc(x.name)+'</h3><p>'+esc(x.desc||"")+'</p></article>'}).join("")+'</div></section>');
 if(k==="hotel"&&moduleOn(p,"rooms"))out.push('<section id="acomodacoes"><span class="kicker">Hospedagem</span><h2>Acomodações</h2><div class="cards">'+(p.rooms||[]).map(function(x){return '<article class="feature">'+(x.img?'<img src="'+esc(x.img)+'" alt="'+esc(x.name||"Foto")+'" loading="lazy">':"")+'<h3>'+esc(x.name)+'</h3><strong class="pr">'+esc(money(x.price))+'</strong><p>'+esc(x.desc||"")+'</p></article>'}).join("")+'</div></section>');
 if(k==="car_repair"&&moduleOn(p,"quote"))out.push('<section id="orcamento" class="alt"><span class="kicker">Orçamento</span><h2>Conte o que seu veículo precisa.</h2><form class="booking-form" data-quote="1"><input name="vehicle" placeholder="Carro / moto / modelo" required><input name="service" placeholder="Serviço desejado" required><textarea name="details" placeholder="Descreva o problema"></textarea><button class="btn" type="submit">Pedir orçamento</button></form></section>');
 return out.join("");
}
function sectionExplicitlyOff(p,k){return Array.isArray(p.sections)&&p.sections.some(function(sec){return sec&&sec.k===k&&sec.on===false})}
function reorderSiteSections(body,p){
 const idToKey={sobre:"about",cardapio:"items",servicos:"items",ofertas:"offers",galeria:"gallery",avaliacoes:"reviews",faq:"faq",equipe:"team",localizacao:"location",contato:"contact"};
 const order=(Array.isArray(p.sections)?p.sections:[]).map(function(sec){return sec&&sec.k}).filter(Boolean);
 if(!order.length)return body;
 const chunks=body.split(/(?=<section )/g).filter(Boolean);
 const keyOf=function(chunk){const m=/^<section id="([^"]+)"/.exec(chunk);return m?idToKey[m[1]]||null:null};
 return chunks.map(function(chunk,i){return {chunk:chunk,i:i,key:keyOf(chunk)}})
  .sort(function(a,b){const ai=a.key?order.indexOf(a.key):-1,bi=b.key?order.indexOf(b.key):-1;
   if(ai>=0&&bi>=0)return ai-bi||a.i-b.i;
   if(ai>=0)return -1; if(bi>=0)return 1; return a.i-b.i;})
  .map(function(x){return x.chunk}).join("");
}
function siteHTML(p){
 const T=TPL[tplKey(p.type)]; if(!p.title || String(p.title).trim().length<4) p.title=p.name||"Bem-vindo"; if(p.name && p.title && String(p.title).trim().length<5 && String(p.name).trim().length>String(p.title).trim().length+4) p.title=p.name;
 const enabled=new Set((p.sections||[]).filter(function(s){return s.on}).map(function(s){return s.k}));
 const primary=(p.designImages&&p.designImages.filter(Boolean).length?p.designImages:[]),imgs=(p.gallery&&p.gallery.filter(Boolean).length?p.gallery:RELEVANT_STOCK[tplKey(p.type)]||RELEVANT_STOCK.generic).filter(Boolean),visuals=(primary.length?primary:imgs);
 const layout=p.layoutVariant||"heroSplit", heroClass=layout==="heroCentered"?"center":layout==="editorial"?"editorial":"";
 const navKeys=["about","items","offers","gallery","team","reviews","faq","location","contact"].filter(function(k){return enabled.has(k)});
 const anchor=function(k){return k==="about"?"sobre":k==="items"?(T.kind.toLowerCase().includes("serv")?"servicos":"cardapio"):k};
 const extraNav=moduleOn(p,"deliveryMode")?'<a href="#cardapio">Cardápio e pedidos</a>':(moduleOn(p,"orders")?'<a href="#pedido">Pedir</a>':"");
 const bookingTypes=["restaurant","pizza","fast_food","barber","salon","pet","gym","clinic","hotel","car_repair"];
 const hasPublicBooking=moduleOn(p,"booking")||moduleOn(p,"reservations")||bookingTypes.includes(String(p.type||"").toLowerCase());
 const publicReservation=moduleOn(p,"reservations")||["restaurant","pizza","fast_food"].includes(String(p.type||"").toLowerCase());
 const nav=(p.level==="essential"&&!hasPublicBooking&&!moduleOn(p,"orders"))?"":'<nav class="nav"><a class="brand wordmark" href="#top"><span>'+esc(p.name)+'</span></a>'+
   navKeys.slice(0,5).map(function(k){return '<a href="#'+anchor(k)+'">'+esc(SECTIONS[k])+'</a>'}).join("")+extraNav+(hasPublicBooking?'<a class="btn booking-open" href="?agendamento=1" data-open-booking="1">'+(publicReservation?'🍽️ Fazer reserva':'📅 Agendar horário')+'</a>':"")+
   (p.whatsapp?'<a class="btn" href="'+esc(wa(p.whatsapp))+'" target="_blank">'+(["barber","salon","pet","car_repair"].includes(p.type)?"Agendar":"Pedir agora")+'</a>':"")+'</nav>';
 const cta=p.whatsapp?'<a class="btn" href="'+esc(wa(p.whatsapp))+'" target="_blank">'+(["barber","salon","pet","car_repair"].includes(p.type)?"Falar / agendar pelo WhatsApp":"Pedir pelo WhatsApp")+'</a>':"";
 const bg=(p.banner||visuals[0])?' style="background-image:url(\''+esc(p.banner||imgs[0])+'\')"':"";
 const suggested="";
 const hero='<header class="hero '+heroClass+'"'+bg+'><div class="hero-content">'+suggested+'<span class="eyebrow">'+esc(p.tagline||((labels[p.type]||"Estabelecimento")+' · Demonstração'))+'</span><h1>'+esc(p.title||p.name)+'</h1><p>'+esc(p.description||"")+'</p><div class="hero-actions">'+(hasPublicBooking?'<button type="button" class="btn booking-open" data-open-booking="1" style="font-size:17px;padding:15px 26px">'+(publicReservation?'🍽️ Fazer reserva':'📅 Agendar atendimento')+'</button>':"")+cta+(p.instagram?'<a class="btn o" href="'+esc(ig(p.instagram))+'" target="_blank">Instagram</a>':"")+'</div></div></header>';
 let body="";
 const copy=({restaurant:{about:'Sabor, cuidado e bons momentos.',items:'Conheça nosso cardápio'},pizza:{about:'Da nossa cozinha direto para sua mesa.',items:'Pizzas feitas para compartilhar'},fast_food:{about:'Seu próximo lanche favorito.',items:'Monte seu pedido'},barber:{about:'Seu estilo, no seu melhor momento.',items:'Serviços da barbearia'},salon:{about:'Cuidado e beleza do seu jeito.',items:'Conheça nossos serviços'},hotel:{about:'Sua estadia começa aqui.',items:'Conheça o hotel'},cafe:{about:'Uma pausa que vale a pena.',items:'Cafés e delícias da casa'},bakery:{about:'Feito com carinho, fresquinho para você.',items:'Da fornada para sua mesa'},clinic:{about:'Cuidado profissional e acolhedor.',items:'Especialidades e atendimentos'},gym:{about:'Seu próximo passo começa aqui.',items:'Treinos e modalidades'},shop:{about:'Peças escolhidas para você.',items:'Explore a coleção'},pet:{about:'Cuidado especial para quem faz parte da família.',items:'Produtos e cuidados'},generic:{about:'Conheça nosso trabalho.',items:'Conheça nossas soluções'}})[tplKey(p.type)]||{about:'Conheça nosso trabalho.',items:'Conheça nossas opções'};
 if(enabled.has("about")&&(p.aboutText||p.description))body+='<section id="sobre"><div class="story"><div><span class="kicker">Conheça</span><h2>'+esc(copy.about)+'</h2><p>'+esc(p.aboutText||p.description)+'</p>'+cta+'</div>'+(visuals[1]?'<img src="'+esc(visuals[1])+'" alt="Foto de '+esc(p.name)+'" loading="lazy">':"")+'</div>'+(Array.isArray(p.highlights)&&p.highlights.length?'<div class="cards site-highlights">'+p.highlights.slice(0,4).map(function(x){return '<article class="feature"><h3>'+esc(x.title||"")+'</h3><p>'+esc(x.desc||"")+'</p></article>'}).join("")+'</div>':"")+'</section>';
 if((enabled.has("items")||moduleOn(p,"deliveryMode"))&&p.items.some(i=>i.active!==false&&(!i.trackStock||Number(i.stock)>0)))body+='<section id="'+anchor("items")+'" class="alt"><span class="kicker">'+esc(T.kind)+'</span><h2>'+esc(copy.items)+'</h2><div class="menu-grid">'+p.items.filter(function(i){return i.active!==false&&(!i.trackStock||Number(i.stock)>0)}).slice(0,24).map(function(i){return '<article class="menu-item">'+(i.img?'<img src="'+esc(i.img)+'" alt="'+esc(i.name||"Foto do item")+'" loading="lazy">':"")+'<div class="menu-body"><small>'+esc(i.cat||"Destaque")+'</small><h3>'+esc(i.name)+'</h3><p>'+esc(i.desc||"")+'</p><div class="item-bottom"><strong class="pr">'+esc(money(i.price))+'</strong>'+((moduleOn(p,"deliveryMode")||moduleOn(p,"orders"))&&p.whatsapp?((moduleOn(p,"deliveryMode")||(["professional","complete"].includes(p.level)&&["restaurant","pizza","fast_food","cafe","bakery"].includes(p.type)))?'<div class="cart-add"><label>Qtd. <input type="number" min="1" max="20" value="1" data-qty-for="'+esc(i.name)+'" aria-label="Quantidade de '+esc(i.name)+'"></label><button class="btn item-order" data-cart-add="1" data-item="'+esc(i.name)+'" data-cat="'+esc(i.cat||"")+'" data-price="'+esc(i.price||"0")+'">Adicionar ao carrinho</button></div>':'<button class="btn item-order" data-item="'+esc(i.name)+'">Pedir</button>'):"")+'</div></div></article>'}).join("")+'</div></section>';
 if(enabled.has("offers"))body+='<section id="ofertas"><div class="promo"><div><span class="kicker" style="color:#fff">Oferta</span><h2>Destaques da semana</h2></div>'+cta+'</div></section>';
 if(moduleOn(p,"gallery")&&!sectionExplicitlyOff(p,"gallery")&&visuals.length)body+='<section id="galeria"><span class="kicker">Visual</span><h2>Galeria</h2><div class="gal">'+visuals.slice(0,6).map(function(x){return '<img src="'+esc(x)+'" alt="Foto de '+esc(p.name)+'" loading="lazy">' }).join("")+'</div></section>';
 if(moduleOn(p,"reviews")&&!sectionExplicitlyOff(p,"reviews")&&p.reviews.length)body+='<section id="avaliacoes"><span class="kicker">Confiança</span><h2>Avaliações</h2><div class="cards">'+p.reviews.slice(0,4).map(function(r){return '<div class="rv"><b style="color:var(--c1)">★★★★★</b><p>'+esc(r.text)+'</p><strong>— '+esc(r.name)+'</strong></div>'}).join("")+'</div></section>';
 if(enabled.has("faq")){const faqs=Array.isArray(p.faqItems)&&p.faqItems.length?p.faqItems.slice(0,5):[{q:"Como entrar em contato?",a:"Use WhatsApp, telefone ou Instagram."},{q:"Onde fica?",a:p.address||"Consulte nosso contato."}];body+='<section id="faq"><span class="kicker">Ajuda</span><h2>Perguntas frequentes</h2>'+faqs.map(function(x){return '<div class="faq"><b>'+esc(x.q||"")+'</b><p>'+esc(x.a||"")+'</p></div>'}).join("")+'</section>';}
 if(moduleOn(p,"staff")&&!sectionExplicitlyOff(p,"team")&&p.staff.length)body+='<section id="equipe"><span class="kicker">Equipe</span><h2>Quem atende você</h2><div class="cards">'+p.staff.map(function(x){return '<article class="feature">'+(x.img?'<img src="'+esc(x.img)+'" alt="'+esc(x.name||"Foto")+'" loading="lazy">':"")+'<h3>'+esc(x.name)+'</h3><p>'+esc(x.role||"")+'</p><small>'+esc(x.specialty||"")+'</small></article>'}).join("")+'</div></section>';
 if(enabled.has("location"))body+='<section id="localizacao"><div class="contact"><div><span class="kicker" style="color:#fff">Visite</span><h2>Estamos por aqui.</h2><p>'+esc(p.address||"Endereço não cadastrado")+'</p>'+(p.address?'<a class="btn" href="https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(p.address)+'" target="_blank">Abrir no mapa</a>':"")+'</div><div><h3>Contato</h3><p>'+esc(p.phone||"")+'</p>'+cta+'</div></div></section>';
 if(enabled.has("contact"))body+='<section id="contato" class="alt"><div class="contact"><div><span class="kicker" style="color:#fff">Contato</span><h2>Vamos conversar?</h2><p>'+esc(p.address||"")+'</p></div><div>'+cta+(p.phone?'<a class="btn o" href="tel:'+esc(p.phone)+'">Ligar</a>':"")+'</div></div></section>';
 body=reorderSiteSections(body,p);body+=specializedSections(p);
 const footer='<footer><div><h3>'+esc(p.name)+'</h3><p>'+esc(p.description||"")+'</p></div><div><h4>Contato</h4><p>'+esc(p.phone||"")+'</p><p>'+esc(p.address||"")+'</p></div><div><h4>Redes</h4>'+(p.instagram?'<p><a href="'+esc(ig(p.instagram))+'" target="_blank">Instagram</a></p>':"")+(p.whatsapp?'<p><a href="'+esc(wa(p.whatsapp))+'" target="_blank">WhatsApp</a></p>':"")+'</div><div><h4>'+esc(p.name)+'</h4><p>© '+new Date().getFullYear()+' '+esc(p.name)+'. Todos os direitos reservados.</p><p>Site criado com o Radar de Clientes.</p></div></footer><img class="wm" src="'+esc(logoURL)+'" alt="">';
 const cartMount=(moduleOn(p,"deliveryMode")||(["professional","complete"].includes(p.level)&&["restaurant","pizza","fast_food","cafe","bakery"].includes(p.type)&&moduleOn(p,"orders")))?'<aside class="cart-widget"><button type="button" class="cart-toggle" id="cartToggle">🛒 Meu pedido <span id="cartCount">0</span></button><div class="cart-panel" id="cartPanel" hidden><h3>Seu pedido</h3><div id="cartLines"><p>Adicione itens do cardápio.</p></div><div class="cart-total">Total <strong id="cartTotal">R$ 0,00</strong></div><label>Seu nome <input id="cartCustomerName" autocomplete="name" placeholder="Nome para o pedido" required></label><label>Telefone para contato <input id="cartCustomerPhone" autocomplete="tel" placeholder="(DDD) 99999-9999"></label><label>Receber pedido <select id="cartFulfillment"><option value="Entrega">Entrega</option><option value="Retirada no local">Retirada no local</option></select></label><label>Endereço de entrega <textarea id="cartAddress" autocomplete="street-address" placeholder="Rua, número, bairro e complemento"></textarea></label><label>Observações <textarea id="cartNotes" placeholder="Ex.: sem cebola, molho à parte..."></textarea></label><fieldset class="cart-pay" id="cartPayOptions" hidden><span class="cart-pay-title">Como você quer pagar?</span><label><input type="radio" name="cartPayMethod" value="pix"> Pix (QR Code na hora)</label><label><input type="radio" name="cartPayMethod" value="card"> Cartão (Mercado Pago)</label><label><input type="radio" name="cartPayMethod" value="manual"> Combinar pelo WhatsApp</label></fieldset><label id="cartPayerEmailWrap" hidden>Seu e-mail para o Pix <input id="cartPayerEmail" type="email" autocomplete="email" placeholder="voce@email.com"></label><div class="cart-pix-result" id="cartPixResult" hidden></div><button class="btn" type="button" id="cartSend">Registrar pedido e continuar no WhatsApp</button><p id="cartStatus" role="status" aria-live="polite" hidden></p></div></aside>':'';return '<div class="site" id="top">'+nav+hero+'<main class="wrap">'+body+'</main>'+footer+cartMount+'</div>';
}
function cartScriptTag(p){return (moduleOn(p,"deliveryMode")||(["professional","complete"].includes(p.level)&&["restaurant","pizza","fast_food","cafe","bakery"].includes(p.type)&&moduleOn(p,"orders")))?String.raw`<script>(function(){var cart=[],clientRequestId=null,payAvailable=false,payMethod="manual",pollTimer=null,siteId=`+JSON.stringify(String(p.id||""))+String.raw`;var API="https://radar-de-clientes-v16.onrender.com";function newRequestId(){if(window.crypto&&crypto.randomUUID)return crypto.randomUUID();return "req-"+Date.now()+"-"+Math.random().toString(36).slice(2,12)+Math.random().toString(36).slice(2,12)}function money(n){return Number(n||0).toLocaleString("pt-BR",{style:"currency",currency:"BRL"})}function num(s){s=String(s||"0").replace(/R\$\s?/gi,"").replace(/\s/g,"");if(s.indexOf(",")>=0)s=s.split(".").join("").replace(",",".");else if(/^\d{1,3}(\.\d{3})+$/.test(s))s=s.split(".").join("");var n=Number(s);return isFinite(n)&&n>=0?Math.round(n*100)/100:0}function draw(){var l=document.getElementById("cartLines"),c=document.getElementById("cartCount"),t=document.getElementById("cartTotal");if(!l)return;l.innerHTML=cart.length?cart.map(function(x,i){return "<div class=\"cart-line\"><span>"+x.name+" × "+x.qty+"</span><strong>"+money(x.price*x.qty)+"</strong><button type=\"button\" data-cart-remove=\""+i+"\">×</button></div>"}).join(""):"<p>Adicione itens do cardápio.</p>";c.textContent=cart.reduce(function(a,x){return a+x.qty},0);t.textContent=money(cart.reduce(function(a,x){return a+x.price*x.qty},0))}function status(t,bad){var el=document.getElementById("cartStatus");if(el){el.hidden=false;el.textContent=t;el.style.color=bad?"#a12626":"inherit"}}function syncPayUI(){var send=document.getElementById("cartSend"),emailWrap=document.getElementById("cartPayerEmailWrap");if(emailWrap)emailWrap.hidden=!(payAvailable&&payMethod==="pix");if(send&&!send.disabled)send.textContent=payAvailable&&payMethod==="pix"?"Registrar pedido e pagar com Pix":payAvailable&&payMethod==="card"?"Registrar pedido e pagar com cartão":"Registrar pedido e continuar no WhatsApp"}function loadPayOptions(){if(!siteId)return;fetch(API+"/api/public/payment-options?siteId="+encodeURIComponent(siteId)).then(function(r){return r.json()}).then(function(d){if(d&&d.ok&&d.payment&&d.payment.available){payAvailable=true;payMethod="pix";var box=document.getElementById("cartPayOptions");if(box){box.hidden=false;var radios=box.querySelectorAll("input[name=cartPayMethod]");for(var i=0;i<radios.length;i++){radios[i].checked=radios[i].value==="pix";radios[i].addEventListener("change",function(){payMethod=this.value;syncPayUI()})}}syncPayUI()}}).catch(function(){})}function pollPayment(orderId,send){var tries=0;function check(){tries++;fetch(API+"/api/public/orders/"+encodeURIComponent(orderId)+"/payment-status?siteId="+encodeURIComponent(siteId)).then(function(r){return r.json()}).then(function(d){if(!d||!d.ok)return;if(d.paymentStatus==="approved"){clearInterval(pollTimer);status("Pagamento confirmado! Seu pedido foi aceito pelo estabelecimento.");clientRequestId=null;cart=[];draw();send.disabled=false;syncPayUI();return}if(["rejected","cancelled","expired","refunded"].indexOf(d.paymentStatus)>=0){clearInterval(pollTimer);status("O pagamento não foi concluído ("+d.paymentStatus+"). O pedido foi cancelado e o estoque liberado; faça um novo pedido se quiser tentar de novo.",true);clientRequestId=null;send.disabled=false;syncPayUI();return}if(tries>90)clearInterval(pollTimer)}).catch(function(){})}pollTimer=setInterval(check,4000);check()}document.addEventListener("click",async function(e){var b=e.target.closest("[data-cart-add]");if(b){var n=b.getAttribute("data-item"),cat=b.getAttribute("data-cat")||"",q=document.querySelectorAll("[data-qty-for]"),qty=1;for(var i=0;i<q.length;i++)if(q[i].getAttribute("data-qty-for")===n)qty=Math.max(1,Math.min(20,Number(q[i].value)||1));var found=cart.find(function(x){return x.name===n&&x.cat===cat}),price=num(b.getAttribute("data-price"));if(found)found.qty=Math.min(99,found.qty+qty);else cart.push({name:n,cat:cat,qty:qty,price:price});draw();document.getElementById("cartPanel").hidden=false;return}var r=e.target.closest("[data-cart-remove]");if(r){cart.splice(Number(r.getAttribute("data-cart-remove")),1);draw();return}if(e.target.closest("#cartToggle")){var panel=document.getElementById("cartPanel");panel.hidden=!panel.hidden;return}var copyBtn=e.target.closest("#cartPixCopy");if(copyBtn){var ta=document.getElementById("cartPixCode");if(ta){ta.select();if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(ta.value);status("Código Pix copiado. Pague no app do seu banco e aguarde a confirmação aqui.")}return}var send=e.target.closest("#cartSend");if(send){if(!cart.length){status("Adicione pelo menos um item.",true);return}var customer=(document.getElementById("cartCustomerName")||{}).value||"",customerPhone=(document.getElementById("cartCustomerPhone")||{}).value||"",fulfillment=(document.getElementById("cartFulfillment")||{}).value||"Entrega",address=(document.getElementById("cartAddress")||{}).value||"",note=(document.getElementById("cartNotes")||{}).value||"",payerEmail=(document.getElementById("cartPayerEmail")||{}).value||"";if(!customer.trim()||!customerPhone.trim()){status("Informe seu nome e telefone para registrar o pedido.",true);return}if(fulfillment==="Entrega"&&!address.trim()){status("Informe o endereço de entrega ou escolha retirada no local.",true);return}var online=payAvailable&&(payMethod==="pix"||payMethod==="card");if(online&&payMethod==="pix"&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payerEmail.trim())){status("Informe um e-mail válido para gerar o Pix.",true);return}var phone="";if(!online){var links=[].slice.call(document.querySelectorAll("a[href*=\"wa.me\"]"));if(links.length)phone=links[0].href.split("wa.me/")[1].split("?")[0];phone=String(phone).replace(/\D/g,"");if(phone.length===10||phone.length===11)phone="55"+phone;if(!phone){status("O WhatsApp do estabelecimento não está cadastrado.",true);return}}if(!clientRequestId)clientRequestId=newRequestId();send.disabled=true;send.textContent="Registrando pedido…";status("Validando preços, disponibilidade e estoque…");try{var response=await fetch(API+"/api/intake/orders",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({siteId:siteId,clientRequestId:clientRequestId,name:customer,contact:customerPhone,fulfillment:fulfillment,address:address,notes:note,items:cart.map(function(x){return{name:x.name,cat:x.cat,quantity:x.qty}})})}),data=await response.json().catch(function(){return{}});if(!response.ok||!data.ok){var dupErr=new Error(data.error||"Não foi possível registrar o pedido.");dupErr.code=data.code||"";throw dupErr}if(online){status("Pedido registrado. Gerando pagamento de "+money(data.total)+"…");var payResponse=await fetch(API+"/api/public/orders/"+encodeURIComponent(data.id)+"/payment",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({siteId:siteId,method:payMethod,payerEmail:payerEmail.trim()})}),pay=await payResponse.json().catch(function(){return{}});if(!payResponse.ok||!pay.ok)throw new Error(pay.error||"Não foi possível gerar o pagamento. Seu pedido ficou registrado; combine pelo WhatsApp.");if(payMethod==="card"){status("Redirecionando para o pagamento seguro do Mercado Pago…");location.href=pay.checkoutUrl;return}var box=document.getElementById("cartPixResult");if(box){box.hidden=false;box.innerHTML=(pay.qrCodeBase64?"<img alt=\"QR Code Pix\" src=\"data:image/png;base64,"+pay.qrCodeBase64+"\">":"")+"<label>Pix Copia e Cola<textarea id=\"cartPixCode\" readonly>"+pay.qrCode+"</textarea></label><button class=\"btn\" type=\"button\" id=\"cartPixCopy\">Copiar código Pix</button>"}status("Pague o Pix de "+money(pay.amount)+" em até 30 minutos. Assim que o Mercado Pago confirmar, seu pedido é aceito automaticamente.");send.textContent="Aguardando pagamento…";pollPayment(data.id,send);return}var msg="Olá! Meu pedido foi registrado no site.\nCódigo: "+data.id+"\n\n"+data.items.map(function(x){return x.quantity+"x "+x.name+" — "+money(x.quantity*x.unitPrice)}).join("\n")+"\n\nTotal: "+money(data.total)+"\nNome: "+customer+"\nTelefone: "+customerPhone+"\nModalidade: "+fulfillment+(fulfillment==="Entrega"?"\nEndereço: "+address:"")+(note?"\nObservações: "+note:"");status("Pedido registrado com sucesso. Abrindo WhatsApp para contato com o estabelecimento…");clientRequestId=null;cart=[];draw();location.href="https://wa.me/"+phone+"?text="+encodeURIComponent(msg)}catch(err){if(err.code==="duplicate_cancelled"||err.code==="duplicate_payload_mismatch")clientRequestId=null;status(err.message||"Falha ao registrar o pedido. Tente novamente.",true);send.disabled=false;syncPayUI()}}});loadPayOptions()})();</script>`:""}
const fullDoc=function(p){
 const name=String(p.name||"").replace(/[^\wÀ-ÿ ]/g,""), waNum=JSON.stringify(p.whatsapp||""), siteId=JSON.stringify(String(p.id||""));
 const bookingTypes=["restaurant","pizza","fast_food","barber","salon","pet","gym","clinic","hotel","car_repair"];
 const hasBooking=moduleOn(p,"booking")||moduleOn(p,"reservations")||bookingTypes.includes(String(p.type||"").toLowerCase());
 const isReservation=moduleOn(p,"reservations")||["restaurant","pizza","fast_food"].includes(String(p.type||"").toLowerCase());
 const serviceList=(p.services&&p.services.length?p.services:p.items||[]).map(x=>'<option value="'+esc(x.name||"")+'">'+esc(x.name||"")+(x.price?' — '+esc(money(x.price)):"")+'</option>').join("");
 const staffList=(p.staff||[]).map(x=>'<option value="'+esc(x.name||"")+'">'+esc(x.name||"")+'</option>').join("");
 const bookingDialog=hasBooking?'<div class="booking-dialog" id="bookingDialog" role="dialog" aria-modal="true" aria-labelledby="bookingHeading"><div class="booking-sheet"><div class="booking-close"><button type="button" data-close-booking="1">← Voltar ao site</button></div><p class="booking-brand">'+esc(p.name)+'</p><h1 class="booking-heading" id="bookingHeading">'+(isReservation?'Reserve sua mesa':'Agende seu atendimento')+'</h1><p class="booking-sub">'+(isReservation?'Preencha as informações abaixo para solicitar sua reserva.':'Preencha as informações abaixo para solicitar seu agendamento.')+'</p><form class="booking-form-public" id="publicBookingForm">'
 +'<label class="booking-field"><span>Seu nome completo</span><input name="name" placeholder="Ex.: Maria Silva" autocomplete="name" required></label>'
 +'<div class="booking-two"><label class="booking-field"><span>Telefone / WhatsApp</span><input name="contact" placeholder="(DDD) 99999-9999" autocomplete="tel" required></label>'
 +'<label class="booking-field"><span>E-mail (opcional)</span><input name="email" type="email" placeholder="voce@email.com" autocomplete="email"></label></div>'
 +(isReservation?'':'<label class="booking-field"><span>Serviço</span><select name="service" required><option value="">Escolha o serviço</option>'+serviceList+'</select></label><label class="booking-field"><span>Profissional</span><select name="professional"><option value="">Qualquer profissional</option>'+staffList+'</select></label>')
 +'<div class="booking-two"><label class="booking-field"><span>'+(isReservation?'Data da reserva':'Data desejada')+'</span><input name="date" type="date" required min="'+new Date().toISOString().slice(0,10)+'"></label>'
 +'<label class="booking-field"><span>Horário desejado</span><select name="time" required><option value="">Selecione um horário</option>'+["08:00","08:30","09:00","09:30","10:00","10:30","11:00","11:30","12:00","12:30","13:00","13:30","14:00","14:30","15:00","15:30","16:00","16:30","17:00","17:30","18:00","18:30","19:00","19:30","20:00","20:30","21:00"].map(x=>'<option value="'+x+'">'+x+'</option>').join("")+'</select></label></div>'
 +(isReservation?'<label class="booking-field"><span>Quantidade de pessoas</span><input name="people" type="number" min="1" max="30" value="2" required></label><div id="tableChoiceWrap" hidden><label class="booking-field"><span>Mesa disponível</span><select name="tableId"><option value="">Selecione uma mesa</option></select></label></div>':'')
 +'<label class="booking-field"><span>Data de aniversário (opcional)</span><input name="birthday" type="date"></label>'
 +'<label class="booking-field"><span>Restrições alimentares (opcional)</span><textarea name="dietaryRestrictions" placeholder="Ex.: alergia a amendoim, sem lactose..."></textarea></label>'
 +'<label class="booking-field"><span>Observações (opcional)</span><textarea name="notes" placeholder="Algo mais que devemos saber?"></textarea></label>'
 +'<label class="booking-consent"><input name="consent" type="checkbox" required><span>Li e concordo com o uso das informações para tratar esta solicitação de '+(isReservation?'reserva':'agendamento')+'.</span></label>'
 +'<button class="booking-submit" type="submit">'+(isReservation?'Enviar solicitação de reserva':'Enviar solicitação de agendamento')+'</button>'
 +'<div class="booking-status" id="bookingStatus" role="status"></div>'
 +'<p class="booking-note">Sua solicitação ficará pendente até o estabelecimento confirmar a disponibilidade.</p></form>'
 +'<section id="manageReservation" style="margin-top:28px;border-top:1px solid #ddd;padding-top:18px"><h2 style="font-size:20px">Remarcar ou cancelar</h2><p style="font-size:13px">Já tem uma reserva confirmada? Use o código e o token recebidos na confirmação. Ao remarcar, o horário antigo só é liberado quando o novo estiver garantido.</p>'
 +'<form id="rescheduleReservationForm" class="booking-form-public"><label class="booking-field"><span>Código da reserva</span><input name="id" required placeholder="Código recebido na confirmação"></label><label class="booking-field"><span>Token da reserva</span><input name="cancellationToken" required placeholder="Token recebido na confirmação"></label><div class="booking-two"><label class="booking-field"><span>Nova data</span><input name="date" type="date" required min="'+new Date().toISOString().slice(0,10)+'"></label><label class="booking-field"><span>Novo horário</span><input name="time" type="time" required></label></div><div class="booking-two"><label class="booking-field"><span>Pessoas</span><input name="people" type="number" min="1" max="30" value="2" required></label><label class="booking-field"><span>Mesa (se o estabelecimento usa mesas)</span><input name="tableId" placeholder="ID da mesa, se houver"></label></div><button class="booking-submit" type="submit">Remarcar reserva</button><div class="booking-status" id="rescheduleStatus" role="status"></div></form>'
 +'<form id="cancelReservationForm" class="booking-form-public" style="margin-top:18px"><label class="booking-field"><span>Código da reserva</span><input name="id" required placeholder="Código recebido na confirmação"></label><label class="booking-field"><span>Token da reserva</span><input name="cancellationToken" required placeholder="Token recebido na confirmação"></label><button class="booking-submit" type="submit">Cancelar reserva</button><div class="booking-status" id="cancelStatus" role="status"></div></form></section></div></div>':'';
 const script='<script>(function(){var siteId='+siteId+',isBooking='+(hasBooking?'true':'false')+',isReservation='+(isReservation?'true':'false')+',waNumber='+waNum+';if(new URLSearchParams(location.search).get("agendamento")==="1"&&isBooking){var s=document.querySelector(".site"),d=document.getElementById("bookingDialog");if(s)s.style.display="none";if(d)d.classList.add("open");}function go(msg){var n=String(waNumber||"").replace(/\\D/g,"");if(n.length===10||n.length===11)n="55"+n;if(!n){alert("WhatsApp do estabelecimento não está cadastrado.");return}location.href="https://wa.me/"+n+"?text="+encodeURIComponent(msg)}document.addEventListener("click",function(e){var open=e.target.closest("[data-open-booking]");if(open){var d=document.getElementById("bookingDialog");if(d){e.preventDefault();d.classList.add("open");d.scrollTop=0;document.body.style.overflow="hidden";var first=d.querySelector("input,select,textarea");if(first)first.focus({preventScroll:true})}return}if(e.target.closest("[data-close-booking]")){if(new URLSearchParams(location.search).get("agendamento")=="1"){location.href=location.pathname;return}var d=document.getElementById("bookingDialog");if(d)d.classList.remove("open");document.body.style.overflow="";return}var b=e.target.closest("[data-item]");if(b)go("Olá! Gostaria de pedir: "+b.getAttribute("data-item")+". Negócio: '+name+'. ")});document.addEventListener("keydown",function(e){if(e.key!=="Escape")return;var d=document.getElementById("bookingDialog");if(d&&d.classList.contains("open")&&new URLSearchParams(location.search).get("agendamento")!=="1"){d.classList.remove("open");document.body.style.overflow=""}});var RADAR_API="https://radar-de-clientes-v16.onrender.com";var form=document.getElementById("publicBookingForm");var availableSlots=[];async function refreshAvailability(){if(!form||!isReservation)return;var dateEl=form.elements.date,peopleEl=form.elements.people,timeEl=form.elements.time,wrap=document.getElementById("tableChoiceWrap"),tableEl=form.elements.tableId;if(!dateEl||!dateEl.value)return;try{var u=new URLSearchParams({siteId:siteId,date:dateEl.value,people:String((peopleEl&&peopleEl.value)||2)});var r=await fetch(RADAR_API+"/api/public/booking-availability?"+u.toString(),{cache:"no-store"}),d=await r.json();if(!r.ok)throw new Error(d.error||"Falha ao consultar horários");availableSlots=d.slots||[];timeEl.innerHTML="<option value=\\"\\">"+(availableSlots.length?"Selecione um horário disponível":"Não há horários disponíveis nesta data")+"</option>"+availableSlots.map(function(x){return "<option value=\\""+x.time+"\\">"+x.time+(x.mode==="capacity"?" · "+x.remaining+" lugares restantes":" · "+x.tables.length+" mesas disponíveis")+"</option>"}).join("");timeEl.disabled=!availableSlots.length;if(wrap)wrap.hidden=true;if(tableEl){tableEl.required=false;tableEl.innerHTML="<option value=\\"\\">Selecione uma mesa</option>"}}catch(err){availableSlots=[]}}if(form&&isReservation){form.elements.date.addEventListener("change",refreshAvailability);if(form.elements.people)form.elements.people.addEventListener("change",refreshAvailability);form.elements.time.addEventListener("change",function(){var slot=availableSlots.find(function(x){return x.time===form.elements.time.value}),wrap=document.getElementById("tableChoiceWrap"),tableEl=form.elements.tableId;if(wrap)wrap.hidden=!(slot&&slot.mode==="tables");if(tableEl){tableEl.required=!!(slot&&slot.mode==="tables");tableEl.innerHTML="<option value=\\"\\">Selecione uma mesa</option>"+(slot&&slot.mode==="tables"?slot.tables.map(function(t){return "<option value=\\""+t.id+"\\">"+t.label+" · "+t.seats+" lugares</option>"}).join(""):"")}})}if(form)form.addEventListener("submit",async function(e){e.preventDefault();var btn=form.querySelector("button[type=submit]"),status=document.getElementById("bookingStatus"),fd=new FormData(form),slot=availableSlots.find(function(x){return x.time===fd.get("time")}),payload={siteId:siteId,name:fd.get("name"),contact:fd.get("contact"),email:fd.get("email"),date:fd.get("date"),time:fd.get("time"),people:fd.get("people"),mode:slot?slot.mode:"capacity",tableId:slot&&slot.mode==="tables"?fd.get("tableId"):null,dietaryRestrictions:fd.get("dietaryRestrictions"),service:fd.get("service"),professional:fd.get("professional"),birthday:fd.get("birthday"),notes:fd.get("notes"),kind:isReservation?"reservation":"booking"};if(isReservation&&availableSlots.length&&!slot){status.classList.add("show");status.textContent="Escolha um horário disponível atualizado antes de continuar.";return}if(slot&&slot.mode==="tables"&&!fd.get("tableId")){status.classList.add("show");status.textContent="Selecione uma mesa disponível.";return}btn.disabled=true;btn.textContent="Enviando…";status.classList.add("show");status.textContent="Enviando sua solicitação…";try{var r=await fetch("https://radar-de-clientes-v16.onrender.com/api/intake/reservations",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)}),d=await r.json();if(!r.ok)throw new Error(d.error||"Não foi possível enviar agora.");var rv=d.reservation||{};status.innerHTML=rv.cancellationToken?("Reserva <b>CONFIRMADA</b> para "+(rv.date||payload.date)+" às "+String(rv.time||payload.time).slice(0,5)+".<br>Código: <b>"+(rv.id||d.id||"")+"</b><br><b>Guarde o token para cancelar ou remarcar:</b><br><code>"+rv.cancellationToken+"</code>"):"Solicitação enviada! Ela está pendente e só estará confirmada quando o estabelecimento responder.";btn.textContent=rv.cancellationToken?"Reserva confirmada":"Solicitação enviada"}catch(err){status.textContent="Não foi possível registrar a solicitação neste momento. Tente novamente ou entre em contato pelo WhatsApp.";btn.disabled=false;btn.textContent="Tentar novamente"}});var rsForm=document.getElementById("rescheduleReservationForm");if(rsForm)rsForm.addEventListener("submit",async function(e){e.preventDefault();var f=e.currentTarget,b=f.querySelector("button"),st=document.getElementById("rescheduleStatus"),fd=new FormData(f);b.disabled=true;st.classList.add("show");st.textContent="Remarcando…";try{var r=await fetch(RADAR_API+"/api/public/reservations/reschedule",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:fd.get("id"),cancellationToken:fd.get("cancellationToken"),date:fd.get("date"),time:fd.get("time"),people:fd.get("people"),tableId:fd.get("tableId")||null})}),d=await r.json();if(!r.ok)throw new Error(d.error||"Não foi possível remarcar.");st.textContent=d.message+" Novo horário: "+d.reservation.date+" às "+String(d.reservation.time).slice(0,5)+".";b.disabled=false}catch(err){st.textContent=err.message;b.disabled=false}});var cancelForm=document.getElementById("cancelReservationForm");if(cancelForm)cancelForm.addEventListener("submit",async function(e){e.preventDefault();var f=e.currentTarget,b=f.querySelector("button"),st=document.getElementById("cancelStatus"),fd=new FormData(f);b.disabled=true;st.classList.add("show");st.textContent="Cancelando…";try{var r=await fetch(RADAR_API+"/api/public/reservations/cancel",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:fd.get("id"),cancellationToken:fd.get("cancellationToken")})}),d=await r.json();if(!r.ok)throw new Error(d.error||"Não foi possível cancelar.");st.textContent=d.message;f.reset()}catch(err){st.textContent=err.message;b.disabled=false}});document.addEventListener("submit",function(e){var f=e.target;if(!f.matches("form")||f.id==="publicBookingForm"||f.id==="rescheduleReservationForm"||f.id==="cancelReservationForm")return;e.preventDefault();var fd=new FormData(f),pairs=[];fd.forEach(function(v,k){if(v)pairs.push(k+": "+v)});go("Olá! Gostaria de solicitar atendimento para '+name+'.\\n"+pairs.join("\\n"))})})();<'+'/script>';
 const cartScript=cartScriptTag(p);
 // V21.20.0: visita agregada por site/dia. Sem cookie, sem identificar a
 // pessoa; o servidor conta no máximo 1 por origem a cada 30 segundos.
 const visitScript='<script>(function(){try{var body=JSON.stringify({siteId:'+JSON.stringify(String(p.id||""))+'});var url="https://radar-de-clientes-v16.onrender.com/api/public/site-visit";if(navigator.sendBeacon){navigator.sendBeacon(url,new Blob([body],{type:"application/json"}))}else{fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:body,keepalive:true,credentials:"omit"}).catch(function(){})}}catch(e){}})();</'+'script>';
 const ogImage=[p.banner,...(p.gallery||[])].find(u=>typeof u==="string"&&/^https?:\/\//i.test(u))||"";
 const favicon=[p.logo,p.banner,...(p.gallery||[])].find(u=>typeof u==="string"&&(/^(https?:|data:image\/)/i.test(u)))||"";
 return '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+RADAR_CSP+'"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="'+esc(p.description||p.name)+'"><meta property="og:type" content="website"><meta property="og:locale" content="pt_BR"><meta property="og:title" content="'+esc(p.title||p.name)+'"><meta property="og:description" content="'+esc(p.description||"")+'">'
 +(ogImage?'<meta property="og:image" content="'+esc(ogImage)+'"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="'+esc(ogImage)+'">':'<meta name="twitter:card" content="summary">')
 +'<meta name="twitter:title" content="'+esc(p.title||p.name)+'"><meta name="twitter:description" content="'+esc(p.description||"")+'">'
 +(favicon?'<link rel="icon" href="'+esc(favicon)+'">':"")
 +'<meta name="theme-color" content="'+esc(p.c1||"#111111")+'"><title>'+esc(p.title||p.name)+'</title><style>'+siteCSS(p)+'</style></head><body>'+siteHTML(p)+bookingDialog+script+cartScript+visitScript+'</body></html>';
};

/* ---------- V14.2 Central de Serviços ---------- */
const SERVICE_MODULES={site:{icon:"🌐",name:"Site profissional",desc:"Site completo com o Designer original do Radar."},social:{icon:"📱",name:"Redes Sociais",desc:"Posts, Stories, bio, calendário e ideias adaptadas ao negócio."},whatsapp:{icon:"💬",name:"WhatsApp Business",desc:"Perfil, mensagens, respostas rápidas e menu de atendimento."},photos:{icon:"📸",name:"Fotos comerciais",desc:"Organização, corte e formatos comerciais para suas imagens."},catalog:{icon:"📋",name:"Catálogo / Cardápio",desc:"Produtos, serviços, categorias, preços e imagens."},booking:{icon:"📅",name:"Agendamento / Reservas",desc:"Base de agenda preparada para evolução futura."},marketing:{icon:"📈",name:"Marketing / CRM",desc:"Prospecção, leads, mensagens e acompanhamento."}};
const SERVICE_KEY="radarServiceProjectsV143";
const OLD_SERVICE_KEY="radarServiceProjectsV142";
function serviceProjects(){try{const now=JSON.parse(localStorage.getItem(SERVICE_KEY)||"[]");if(now.length)return now;const old=JSON.parse(localStorage.getItem(OLD_SERVICE_KEY)||"[]");if(old.length)localStorage.setItem(SERVICE_KEY,JSON.stringify(old));return old}catch{return[]}}
function saveServiceProject(x){const a=serviceProjects(),id=String(x.id||crypto.randomUUID());x.id=id;const i=a.findIndex(y=>String(y.id)===id);if(i<0)a.push(x);else a[i]={...a[i],...x,updatedAt:new Date().toISOString()};localStorage.setItem(SERVICE_KEY,JSON.stringify(a));const b=platforms.find(p=>String(p.id)===String(x.businessId)||p.name===x.name?.split(" · ")[0]);if(b){const sale=saleForBusiness(b);advanceSale(sale.id,"demo",{service:SERVICE_MODULES[x.module]?.name||x.module,businessId:b.id})}return x}
function currentBusinessForService(){return platforms[0]||results[0]||null}
function recommendedServices(p){if(!p)return[];const a=[];if(!p.whatsapp)a.push("whatsapp");if(!p.items?.length)a.push("catalog");if(!p.gallery?.length)a.push("photos");if(["barber","salon","pet","gym","clinic","hotel","car_repair"].includes(p.type))a.push("booking");a.push("marketing");return [...new Set(a)].slice(0,5)}
function renderServiceCentral(){const mount=$("serviceCentral");if(!mount)return;const a=serviceProjects();const list=a.slice().reverse().slice(0,20).map(x=>`<article class="saved-service"><div><span>${SERVICE_MODULES[x.module]?.icon||"📦"}</span><div><b>${esc(x.name)}</b><small>${esc(SERVICE_MODULES[x.module]?.name||x.module)} · ${new Date(x.createdAt).toLocaleDateString("pt-BR")}</small></div></div><div class="saved-service-actions"><button class="secondary" data-open-service="${x.id}">✏️ Editar</button><button class="secondary" data-preview-service="${x.id}">👁️ Prévia</button><button class="danger" data-delete-service="${x.id}">🗑️ Apagar</button></div></article>`).join("");mount.innerHTML=`<section class="panel service-central"><div class="section-head"><div><span class="eyebrow-ui">V14.3 · CENTRAL</span><h2>📦 Central de Projetos</h2><p>Os projetos salvos ficam aqui para editar ou apagar. Para criar um novo projeto, use o botão “Criar projeto” ao lado de “Confirmar e conversar” em cada negócio. Cada projeto salvo pode ser editado, pré-visualizado ou apagado aqui.</p></div></div><h3 class="saved-title">Projetos salvos</h3>${list||'<div class="empty">Nenhum projeto de serviço criado ainda.</div>'}</section>`}
function openService(key,business,saved){if(key==="site"){const b=business||currentBusinessForService();if(!b){alert("Pesquise ou selecione um negócio primeiro.");return}const existing=platforms.find(x=>x.id===b.id)||platforms.find(x=>x.name===b.name);if(existing)openEditor(existing,"adm");else createPlatform(b);return}const info=SERVICE_MODULES[key],p=business||currentBusinessForService(),modal=document.createElement("div");modal.className="service-modal";modal.innerHTML=serviceToolHTML(key,info,p);document.body.appendChild(modal);bindServiceTool(modal,key,p,saved)}
function serviceToolHTML(key,info,p){const ctx=p?`Negócio em foco: <b>${esc(p.name)}</b>`:"Nenhum negócio selecionado.";if(key==="social")return `<div class="service-box wide"><button class="close">×</button><span class="eyebrow-ui">V14.3 · REDES SOCIAIS</span><h2>${info.icon} ${info.name}</h2><div class="service-context">${ctx}</div><div class="tool-grid"><label>Rede<select id="smNetwork"><option>Instagram</option><option>Facebook</option><option>TikTok</option></select></label><label>Formato<select id="smFormat"><option>Post</option><option>Story</option><option>Reels</option></select></label><label>Objetivo<select id="smGoal"><option>Divulgação</option><option>Vendas</option><option>Engajamento</option><option>Apresentação</option><option>Promoção</option></select></label><label>Tom<select id="smTone"><option>Profissional</option><option>Descontraído</option><option>Premium</option><option>Direto para vendas</option></select></label><label>Tema<input id="smTopic" placeholder="Ex.: promoção de fim de semana"></label><label>Oferta/CTA<input id="smCta" placeholder="Ex.: peça pelo WhatsApp"></label></div><div class="actions"><button class="primary" data-generate-social>✨ Gerar conteúdo</button><button class="secondary" data-generate-calendar>📅 Gerar semana</button></div><label>Conteúdo gerado<textarea id="smResult" rows="12" placeholder="O conteúdo aparecerá aqui..."></textarea></label><h3>Perfil</h3><div class="tool-grid"><label>Bio<textarea id="smBio" rows="4" placeholder="Bio comercial..."></textarea></label><label>Destaques<textarea id="smHighlights" rows="4" placeholder="Ex.: Cardápio | Promoções | Endereço"></textarea></label></div><div class="actions"><button class="secondary" data-copy-result="smResult">📋 Copiar conteúdo</button><button class="secondary" data-copy-result="smBio">📋 Copiar bio</button><button class="primary" data-save-service>💾 Salvar projeto</button></div></div>`;
if(key==="whatsapp")return `<div class="service-box wide"><button class="close">×</button><span class="eyebrow-ui">V14.3 · WHATSAPP BUSINESS</span><h2>${info.icon} ${info.name}</h2><div class="service-context">${ctx}</div><div class="tool-grid">${inpStatic("waBusinessName","Nome",p?.name||"")}${inpStatic("waDescription","Descrição",p?.description||"")}${inpStatic("waHours","Horário","Ex.: Seg-Sáb 09h às 19h")}${inpStatic("waAddress","Endereço",p?.address||"")}${inpStatic("waCategory","Categoria",labels[p?.type]||"")}</div><h3>Mensagens automáticas</h3><div class="tool-grid"><label>Saudação<textarea id="waGreeting" rows="3">Olá! Seja bem-vindo(a) à ${esc(p?.name||"nossa empresa")}.</textarea></label><label>Ausência<textarea id="waAway" rows="3">No momento estamos fora do horário. Assim que possível responderemos.</textarea></label><label>Encerramento<textarea id="waClosing" rows="3">Obrigado pelo contato! Ficamos à disposição.</textarea></label><label>Resposta rápida<textarea id="waQuick" rows="3">Olá! Vou verificar isso para você.</textarea></label></div><h3>Menu de atendimento</h3><div class="tool-grid"><label>Opção 1<input id="waOpt1" value="Ver catálogo/cardápio"></label><label>Opção 2<input id="waOpt2" value="Agendar atendimento"></label><label>Opção 3<input id="waOpt3" value="Endereço e horário"></label><label>Opção 4<input id="waOpt4" value="Falar com atendente"></label></div><div class="actions"><button class="primary" data-generate-wa>✨ Montar configuração</button><button class="secondary" data-copy-result="waResult">📋 Copiar</button><button class="primary" data-save-service>💾 Salvar projeto</button></div><textarea id="waResult" rows="12" placeholder="A configuração aparecerá aqui..."></textarea></div>`;
if(key==="photos")return `<div class="service-box wide"><button class="close">×</button><span class="eyebrow-ui">V14.2 · FOTOS</span><h2>${info.icon} ${info.name}</h2><div class="service-context">${ctx}</div><p>As ferramentas desta primeira fase funcionam no navegador, sem alterar o arquivo original.</p><div class="actions"><button class="secondary" data-photo-upload>➕ Adicionar fotos</button><input id="photoInput" type="file" accept="image/*" multiple hidden></div><div id="photoPreview" class="photo-tool-grid"></div><div class="tool-grid"><label>Formato<select id="photoFormat"><option value="original">Original</option><option value="square">Quadrado 1:1</option><option value="post">Instagram 4:5</option><option value="story">Story 9:16</option><option value="banner">Banner 16:9</option></select></label><label>Raio<select id="photoRadius"><option value="0">Sem arredondar</option><option value="18">Arredondado</option><option value="999">Circular</option></select></label></div><div class="actions"><button class="primary" data-photo-apply>Aplicar formato</button><button class="primary" data-save-service>💾 Salvar projeto</button></div></div>`;
if(key==="catalog")return `<div class="service-box wide"><button class="close">×</button><span class="eyebrow-ui">V14.2 · CATÁLOGO</span><h2>${info.icon} ${info.name}</h2><div class="service-context">${ctx}</div><p class="draft-note">Itens iniciais podem ser sugestões. Confirme nomes, preços e informações antes de publicar.</p><div id="catalogRows"></div><div class="actions"><button class="secondary" data-add-catalog>➕ Adicionar item</button><button class="primary" data-save-catalog>💾 Salvar catálogo</button></div></div>`;
return `<div class="service-box wide"><button class="close">×</button><span class="eyebrow-ui">V14.2 · ${info.name.toUpperCase()}</span><h2>${info.icon} ${info.name}</h2><div class="service-context">${ctx}</div><p>Este módulo foi preparado como base local nesta versão. A agenda online compartilhada ficará para uma etapa posterior.</p><div class="tool-grid"><label>Horário de abertura<input id="bkOpen" value="09:00"></label><label>Horário de fechamento<input id="bkClose" value="19:00"></label><label>Duração padrão<input id="bkDuration" value="45 min"></label><label>Intervalo<input id="bkBreak" value="12:00–13:00"></label></div><div class="actions"><button class="primary" data-save-service>💾 Salvar configuração</button></div></div>`}
function inpStatic(id,label,value){return `<label>${label}<input id="${id}" value="${esc(value)}"></label>`}
function openServicePreview(id){const x=serviceProjects().find(y=>String(y.id)===String(id));if(!x)return;const d=x.data||{};$("servicePreviewTitle").textContent=(SERVICE_MODULES[x.module]?.icon||"📦")+" "+(x.name||"Prévia");let html="<div class='result-preview'>";
if(x.module==="social")html+=`<div class="preview-card"><h3>${esc(d.smNetwork||"Instagram")} · ${esc(d.smFormat||"Post")}</h3><p>${esc(d.smResult||"Nenhum conteúdo gerado ainda.").replace(/\n/g,"<br>")}</p></div><div class="preview-card"><h3>Bio</h3><p>${esc(d.smBio||"—").replace(/\n/g,"<br>")}</p><p><b>Destaques:</b> ${esc(d.smHighlights||"—")}</p></div>`;
else if(x.module==="whatsapp")html+=`<div class="preview-card"><h3>${esc(d.waBusinessName||"WhatsApp Business")}</h3><p>${esc(d.waDescription||"—")}</p><p><b>Horário:</b> ${esc(d.waHours||"—")}<br><b>Endereço:</b> ${esc(d.waAddress||"—")}</p></div><div class="preview-card"><h3>Menu</h3><ol>${[1,2,3,4].map(i=>d["waOpt"+i]).filter(Boolean).map(v=>`<li>${esc(v)}</li>`).join("")}</ol></div><div class="preview-card"><h3>Mensagens</h3><p>${esc(d.waResult||"Gere a configuração para ver o resultado.").replace(/\n/g,"<br>")}</p></div>`;
else if(x.module==="photos")html+=`<div class="preview-card"><p><b>Formato:</b> ${esc(d.photoFormat||"Original")}</p><div class="preview-photo-grid">${(d.photoImages||[]).map(u=>`<img src="${esc(u)}" alt="">`).join("")||"<div class='empty'>Nenhuma foto salva.</div>"}</div></div>`;
else if(x.module==="catalog")html+=`<div class="catalog-preview-grid">${(d.catalogItems||[]).map(i=>`<article class="preview-card">${i.img?`<img src="${esc(i.img)}" alt="">`:""}<small>${esc(i.cat||"Item")}</small><h3>${esc(i.name||"Sem nome")}</h3><p>${esc(i.desc||"")}</p><strong>${esc(i.price||"")}</strong></article>`).join("")||"<div class='empty'>Nenhum item salvo.</div>"}</div>`;
else html+=Object.entries(d).filter(([k,v])=>v).map(([k,v])=>`<div class="preview-card"><b>${esc(k)}</b><p>${esc(v).replace(/\n/g,"<br>")}</p></div>`).join("")||"<div class='empty'>Nenhum conteúdo salvo.</div>";
html+="</div>";$("servicePreviewBody").innerHTML=html;$("servicePreviewDialog").showModal()}
function bindServiceTool(modal,key,p,saved=null){modal.querySelector(".close").onclick=()=>modal.remove();if(key==="social"){modal.querySelector("[data-generate-social]").onclick=()=>{const n=p?.name||"seu negócio",topic=modal.querySelector("#smTopic").value||"apresentação do negócio",net=modal.querySelector("#smNetwork").value,fmt=modal.querySelector("#smFormat").value,tone=modal.querySelector("#smTone").value,goal=modal.querySelector("#smGoal").value,cta=modal.querySelector("#smCta").value||"Fale conosco e saiba mais";modal.querySelector("#smResult").value=`${fmt} · ${net} · ${goal}\n\n${n} — ${topic}.\nMostre ao público o que torna seu negócio especial e destaque uma informação real do estabelecimento.\n\nCTA: ${cta}.\n\n#${slug(n)} #${slug(topic)} #negociolocal`;const bio=modal.querySelector("#smBio");if(!bio.value)bio.value=`${n} | ${labels[p?.type]||"Negócio local"}\nProdutos e serviços para você.\n📍 ${p?.address||"Atendimento local"}\n💬 Fale conosco pelo WhatsApp.`;if(!modal.querySelector("#smHighlights").value)modal.querySelector("#smHighlights").value="Serviços | Produtos | Promoções | Endereço"};modal.querySelector("[data-generate-calendar]").onclick=()=>{const n=p?.name||"seu negócio",goal=modal.querySelector("#smGoal").value;const days=["Segunda","Terça","Quarta","Quinta","Sexta","Sábado","Domingo"];modal.querySelector("#smResult").value=days.map((d,i)=>`${d}: ${i===0?"Apresentação do negócio":i===1?"Produto/serviço em destaque":i===2?"Dica ou conteúdo educativo":i===3?"Bastidores/prova social":i===4?"Oferta ou chamada para WhatsApp":i===5?"Story com interação":"Resumo da semana"}\nObjetivo: ${goal}\nNegócio: ${n}`).join("\n\n")};}if(key==="whatsapp")modal.querySelector("[data-generate-wa]").onclick=()=>{const n=modal.querySelector("#waBusinessName").value||p?.name||"empresa";const opts=[1,2,3,4].map(i=>modal.querySelector(`#waOpt${i}`).value).filter(Boolean);const g=modal.querySelector("#waGreeting").value,a=modal.querySelector("#waAway").value,c=modal.querySelector("#waClosing").value,q=modal.querySelector("#waQuick").value;modal.querySelector("#waResult").value=`PERFIL WHATSAPP BUSINESS\nNome: ${n}\nCategoria: ${modal.querySelector("#waCategory").value}\nDescrição: ${modal.querySelector("#waDescription").value}\nHorário: ${modal.querySelector("#waHours").value}\nEndereço: ${modal.querySelector("#waAddress").value}\n\nSAUDAÇÃO\n${g}\n\nAUSÊNCIA\n${a}\n\nENCERRAMENTO\n${c}\n\nRESPOSTA RÁPIDA\n${q}\n\nMENU\n${opts.map((x,i)=>`${i+1}️⃣ ${x}`).join("\n")}`};if(key==="photos"){const input=modal.querySelector("#photoInput"),grid=modal.querySelector("#photoPreview");modal.querySelector("[data-photo-upload]").onclick=()=>input.click();input.onchange=()=>{grid.innerHTML="";[...input.files].forEach(f=>{const u=URL.createObjectURL(f);const img=document.createElement("img");img.src=u;img.dataset.src=u;const rd=new FileReader();rd.onload=()=>img.dataset.dataUrl=rd.result;rd.readAsDataURL(f);grid.appendChild(img)})};modal.querySelector("[data-photo-apply]").onclick=()=>{grid.querySelectorAll("img").forEach(i=>{const r=+modal.querySelector("#photoRadius").value;i.style.borderRadius=r+"px";i.style.aspectRatio=modal.querySelector("#photoFormat").value==="square"?"1/1":modal.querySelector("#photoFormat").value==="story"?"9/16":modal.querySelector("#photoFormat").value==="banner"?"16/9":"auto";i.style.objectFit="cover"})}}if(key==="catalog")renderCatalogRows(modal,p);modal.querySelector("[data-add-catalog]")?.addEventListener("click",()=>addCatalogRow(modal));modal.querySelector("[data-save-catalog]")?.addEventListener("click",()=>{const items=[...modal.querySelectorAll(".catalog-row")].map(r=>({name:r.querySelector("[data-c-name]").value,cat:r.querySelector("[data-c-cat]").value,price:r.querySelector("[data-c-price]").value,desc:r.querySelector("[data-c-desc]").value,img:r.querySelector("[data-c-img]").value}));if(p){p.items=items;ensureBusinessData(p);save();setStatus("Catálogo salvo e integrado ao projeto.")}const id=saved?.id||crypto.randomUUID();saveServiceProject({id,module:key,name:`${p?.name||saved?.name||"Meu negócio"} · ${SERVICE_MODULES[key].name}`,businessId:p?.id||saved?.businessId||null,createdAt:saved?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString(),data:{catalogItems:items}});modal.remove();renderServiceCentral()});modal.querySelector("[data-save-service]")?.addEventListener("click",()=>{const id=saved?.id||crypto.randomUUID();saveServiceProject({id,module:key,name:`${p?.name||"Meu negócio"} · ${SERVICE_MODULES[key].name}`,businessId:p?.id||saved?.businessId||null,createdAt:saved?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString(),data:(()=>{const d=collectToolData(modal,key);if(key==="photos")d.photoImages=[...modal.querySelectorAll("#photoPreview img")].map(i=>i.dataset.dataUrl).filter(Boolean);return d})()});modal.remove();renderServiceCentral();setStatus(saved?"Projeto atualizado na Central.":"Projeto salvo na Central.")});modal.querySelectorAll("[data-copy-result]").forEach(b=>b.onclick=()=>{copy(modal.querySelector("#"+b.dataset.copyResult).value);b.textContent="✓ Copiado";setTimeout(()=>b.textContent="📋 Copiar",900)});if(saved){hydrateServiceTool(modal,saved);if(key==="catalog")renderCatalogRows(modal,p);if(saved.data?.smResult&&modal.querySelector("#smResult"))modal.querySelector("#smResult").value=saved.data.smResult;if(saved.data?.waResult&&modal.querySelector("#waResult"))modal.querySelector("#waResult").value=saved.data.waResult}}
function hydrateServiceTool(modal,saved){if(!saved?.data)return;Object.entries(saved.data).forEach(([id,value])=>{const el=modal.querySelector("#"+CSS.escape(id));if(el&&el.type!=="file")el.value=value;});if(saved.module==="catalog"){} }
function collectToolData(m,key){const o={};m.querySelectorAll("input,textarea,select").forEach(x=>{if(x.id)o[x.id]=x.value});return o}
function renderCatalogRows(m,p){const mount=m.querySelector("#catalogRows");mount.innerHTML="";const arr=(p?.items||[]).slice(0,30);(arr.length?arr:[{name:"",cat:"",price:"",desc:"",img:""}]).forEach(x=>addCatalogRow(m,x))}
function addCatalogRow(m,x={name:"",cat:"",price:"",desc:"",img:""}){const mount=m.querySelector("#catalogRows"),row=document.createElement("div");row.className="catalog-row";row.innerHTML=`<input data-c-name placeholder="Nome" value="${esc(x.name||"")}"><input data-c-cat placeholder="Categoria" value="${esc(x.cat||"")}"><input data-c-price placeholder="Preço" value="${esc(x.price||"")}"><input data-c-desc placeholder="Descrição" value="${esc(x.desc||"")}"><input data-c-img placeholder="URL da imagem (opcional)" value="${esc(x.img||"")}"><button class="secondary" type="button">×</button>`;row.querySelector("button").onclick=()=>row.remove();mount.appendChild(row)}
function slug(s){return String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")}
/* ---------- Editor: criador + Designer + ADM (mesmo painel) ---------- */
const getP=(o,path)=>path.split(".").reduce((a,k)=>a==null?a:a[k],o);
function setP(o,path,v){const ks=path.split(".");const l=ks.pop();ks.reduce((a,k)=>a[k],o)[l]=v;const map={c1:"c1",c2:"c2",font:"font",btn:"shape",layoutVariant:"hero",density:"density",dark:"dark",visualStyle:"visualStyle"};if(path==="banner"&&Array.isArray(o.designProposals)&&Number.isInteger(o.selectedDesign)){const d=o.designProposals[o.selectedDesign];if(d)d.images[0]=v;if(Array.isArray(o.designImages))o.designImages[0]=v}if(map[path]&&Array.isArray(o.designProposals)&&Number.isInteger(o.selectedDesign)){const d=o.designProposals[o.selectedDesign];if(d)d[map[path]]=v}}
const inp=(path,label,type="text",ph="")=>`<label>${label}<input type="${type}" data-p="${path}" placeholder="${esc(ph)}" value="${esc(getP(ed,path)||"")}"></label>`;
const colorInp=(path,label,fallback)=>`<label>${label}<input type="color" data-p="${path}" value="${esc(getP(ed,path)||fallback||"#000000")}"></label>`;
const sel=(path,label,opts)=>`<label>${label}<select data-p="${path}">${opts.map(([v,t])=>`<option value="${esc(v)}" ${String(getP(ed,path))===v?"selected":""}>${esc(t)}</option>`).join("")}</select></label>`;
const mini=(path,ph)=>`<input data-p="${path}" placeholder="${ph}" value="${esc(getP(ed,path)||"")}">`;
function openEditor(p,mode){ed=JSON.parse(JSON.stringify(p));if(!Array.isArray(ed.history))ed.history=[];if(!ed.history.length)recordHistory("Versão ao abrir o editor");edMode=mode;tab="previa";setAutosaveStatus("Salvamento automático ligado.");$("edTitle").textContent=p.name||"Editar site";renderTab();$("editorDialog").showModal();document.body.classList.toggle("visual-editor-mode",editorMode);drawLivePreview();}
// V18.0.0: um único link canônico por projeto. A prévia, o botão de abrir,
// copiar e enviar usam o ID do próprio site; o servidor resolve os dados.
function publicSiteLinkFor(p){
 if(!p||!p.id)return "";
 return `${location.origin}/site/${encodeURIComponent(String(p.id))}`;
}
function demoLinkFor(p){
 const sale=sales.find(s=>String(s.platformId||s.businessId)===String(p?.id)||String(s.businessId)===String(p?.id)||s.name===p?.name);
 return sale&&sale.id?publicSiteLinkFor(p):"";
}
function publicLinkFor(p){ return publicSiteLinkFor(p); }
function admHeader(){const demo=demoLinkFor(ed);const pub=publicLinkFor(ed);return `<div class="adm-top"><div><span class="eyebrow-ui">🔐 ADM V9</span><strong>${esc(ed.name)}</strong><small>Edite e publique o site do cliente.</small></div><div class="adm-links"><button type="button" class="primary" data-act="open-local-preview">👁️ Abrir prévia</button>${demo?`<button type="button" data-act="open-public-demo">🌐 Abrir demonstração pública</button><button type="button" data-act="send-demo">📨 Enviar ao cliente</button>`:`<button type="button" data-act="open-public-site">🌐 Abrir site público</button>`}<button type="button" data-act="copy-public">📋 Copiar ${demo?"link da demonstração":"link público"}</button></div></div>`}
function renderTab(){const tabMap={dados:tabDados,manual:tabManual,ia:tabIA,funcoes:tabFuncoes,conteudo:tabConteudo,design:tabDesign,previa:tabPrevia,historico:tabHistorico,final:tabFinal};const nav=[["previa","Prévia"],["dados","Informações"],["manual","Edição manual"],["ia","IA e conteúdo"],["conteudo","Seções"],["design","Estilo visual"],["funcoes","Funções"],["historico","Histórico"],["final","Publicar"]];$("tabs").innerHTML=nav.map(([k,v])=>`<button type="button" data-act="tab" data-v="${k}" class="${k===tab?"active":""}"><span>${({previa:"▣",dados:"Aa",manual:"✥",ia:"✦",conteudo:"▦",design:"◈",funcoes:"⚙",historico:"↺",final:"↗"})[k]}</span>${v}</button>`).join("");$("edBody").innerHTML=(edMode==="adm"&&!editorMode?admHeader():"")+(tabMap[tab]||tabDados)();if(tab==="previa")drawFrame();if(tab==="final"&&typeof loadDomainPanel==="function")loadDomainPanel();drawLivePreview()}
function tabDados(){return`<div class="creator-intro"><div><span class="eyebrow-ui">CRIADOR V21.20.7</span><h3>Monte o site de ${esc(ed.name||"seu negócio")}</h3><p>O Radar gera uma primeira versão visual e conteúdo sugerido. Confirme tudo antes de publicar.</p></div><button type="button" class="primary" data-act="auto">✨ Gerar automaticamente</button></div><section class="editor-group"><h4>1. Nível do site</h4><div class="level-grid">${Object.entries(LEVELS).map(([k,v])=>`<label class="level-card ${ed.level===k?"selected":""}"><input type="radio" name="site-level" data-p="level" value="${k}" ${ed.level===k?"checked":""}><strong>${v.name}</strong><span>${v.desc}</span></label>`).join("")}</div></section><section class="editor-group"><h4>2. Informações do negócio</h4><div class="admin-grid">${sel("type","Tipo",Object.entries(labels))}${inp("name","Nome")}${inp("title","Título principal")}${inp("phone","Telefone")}${inp("whatsapp","WhatsApp")}${inp("instagram","Instagram")}</div>${inp("address","Endereço")}<label>Descrição<textarea data-p="description" rows="3">${esc(ed.description||"")}</textarea></label></section>`}
function tabManual(){
 const sections=Array.isArray(ed.sections)?ed.sections:[];
 const range=(key,label,min,max,step=1,unit='px')=>`<label class="manual-range">${label}<output>${Number(ed[key]||0)}${unit}</output><input type="range" min="${min}" max="${max}" step="${step}" data-p="${key}" value="${Number(ed[key]||0)}"></label>`;
 const url=(ed.banner||'').startsWith('data:')?'':(ed.banner||'');
 return `<section class="manual-editor-intro"><span class="eyebrow-ui">RADAR STUDIO · EDIÇÃO MANUAL</span><h3>Edite o site sem depender da IA</h3><p>Altere textos, posição do título, tamanho das letras, alinhamento, imagem principal, galeria e ordem das seções. As mudanças aparecem na prévia ao lado.</p></section>
 <section class="manual-editor-card"><h4>✍️ Texto e tipografia</h4><div class="admin-grid"><label>Título principal<input data-p="title" value="${esc(ed.title||ed.name||'')}"></label><label>Alinhamento do texto<select data-p="heroTextAlign"><option value="left" ${(!ed.heroTextAlign||ed.heroTextAlign==='left')?'selected':''}>Esquerda</option><option value="center" ${ed.heroTextAlign==='center'?'selected':''}>Centro</option><option value="right" ${ed.heroTextAlign==='right'?'selected':''}>Direita</option></select></label></div><label>Frase de destaque<input data-p="tagline" maxlength="100" value="${esc(ed.tagline||'')}" placeholder="Uma frase curta sobre a marca"></label><label>Descrição principal<textarea rows="3" data-p="description">${esc(ed.description||'')}</textarea></label><label>Texto da seção Sobre<textarea rows="4" data-p="aboutText">${esc(ed.aboutText||'')}</textarea></label>${range('headingSize','Tamanho dos títulos',32,88,1)}${range('bodySize','Tamanho dos textos',12,24,1)}<div class="manual-two-col">${range('titleOffsetX','Mover título na horizontal',-180,180,2)}${range('titleOffsetY','Mover título na vertical',-140,140,2)}${range('descriptionOffsetX','Mover descrição na horizontal',-180,180,2)}${range('descriptionOffsetY','Mover descrição na vertical',-140,140,2)}</div><p class="hint">Use os controles para posicionar o título e a descrição. Valores negativos movem para cima/esquerda; positivos para baixo/direita.</p></section>
 <section class="manual-editor-card"><h4>🖼️ Imagens</h4><label>URL da imagem principal<input data-p="banner" value="${esc(url)}" placeholder="https://... (ou envie um arquivo abaixo)"></label><label class="secondary manual-upload">Enviar/trocar imagem principal<input type="file" accept="image/*" data-file="banner"></label>${range('bannerPositionX','Enquadramento horizontal da imagem',0,100,1,'%')}${range('bannerPositionY','Enquadramento vertical da imagem',0,100,1,'%')}<h4>Galeria de imagens</h4><p class="hint">Envie fotos, remova as que não quer ou altere sua ordem com as setas.</p>${(ed.gallery||[]).map((g,i)=>`<div class="manual-image-row">${g?`<img src="${esc(g)}" alt="Imagem ${i+1}">`:'<div class="manual-image-empty">Sem imagem</div>'}<label>Imagem ${i+1}<input data-p="gallery.${i}" value="${g.startsWith('data:')?'Imagem enviada':esc(g)}" ${g.startsWith('data:')?'readonly':''} placeholder="URL da imagem"></label><button type="button" data-act="up" data-l="gallery" data-i="${i}" ${i===0?'disabled':''}>↑</button><button type="button" data-act="down" data-l="gallery" data-i="${i}" ${i===(ed.gallery||[]).length-1?'disabled':''}>↓</button><button type="button" data-act="del" data-l="gallery" data-i="${i}">×</button></div>`).join('')}<div class="actions"><label class="secondary manual-upload">➕ Adicionar imagens<input type="file" accept="image/*" multiple data-file="gallery.multi"></label><button type="button" data-act="add" data-l="gallery">Adicionar espaço de imagem</button></div></section>
 <section class="manual-editor-card"><h4>▤ Ordem e presença das seções</h4><p class="hint">Mova seções para cima/baixo ou ative/desative no painel Funções quando houver essa opção.</p>${sections.map((sec,i)=>`<div class="manual-section-row"><span><b>${esc(sec.label||SECTIONS[sec.k]||sec.k||('Seção '+(i+1)))}</b><small>${sec.on?'Visível':'Desativada'}</small></span><label class="secondary" style="margin:0"><input type="checkbox" data-section-toggle="${i}" ${sec.on?'checked':''}> Mostrar</label><button type="button" data-act="up" data-l="sections" data-i="${i}" ${i===0?'disabled':''}>↑</button><button type="button" data-act="down" data-l="sections" data-i="${i}" ${i===sections.length-1?'disabled':''}>↓</button></div>`).join('')||'<p class="hint">Este projeto ainda não tem seções configuradas.</p>'}</section>`;
}
function tabIA(){return `<section class="panel"><div class="creator-intro"><div><span class="eyebrow-ui">V21.5.2 · CHAT IA + EDITOR MANUAL</span><h3>Editar site com inteligência artificial</h3><p>Descreva o que deseja mudar. A IA pode propor cores de fundo, textos, tamanhos de fonte, formatos e composição. Nada é publicado automaticamente.</p></div></div><label>O que você quer melhorar?<textarea id="aiSiteInstruction" rows="4" maxlength="2500" placeholder="Ex.: mude o fundo de toda a página para azul-marinho, deixe os textos brancos, aumente os títulos e reformule o layout inteiro sem remover o carrinho."></textarea></label><div class="actions"><button type="button" class="primary" data-act="ai-apply">✨ Gerar alterações com IA</button><span id="aiSiteStatus" class="hint" role="status">A chave é usada no servidor do Render; não fica exposta no navegador.</span></div><div class="suggestion-note"><b>Controle:</b> as sugestões aparecem na prévia do editor. Revise nome, textos, itens, cores e preços antes de salvar ou publicar. A IA não publica sozinha.</div></section>`}
async function applyAISiteEdit(button){
 const instruction=$("aiSiteInstruction")?.value.trim();
 const status=$("aiSiteStatus");
 if(!instruction){if(status)status.textContent="Escreva primeiro o que deseja alterar.";return}
 button.disabled=true;button.textContent="⏳ Criando sugestão…";
 if(status)status.textContent="Enviando instrução ao servidor seguro…";
 try{
  const project={name:ed.name,type:ed.type,title:ed.title,tagline:ed.tagline,description:ed.description,aboutText:ed.aboutText,highlights:ed.highlights,faqItems:ed.faqItems,c1:ed.c1,c2:ed.c2,backgroundColor:ed.backgroundColor,textColor:ed.textColor,surfaceColor:ed.surfaceColor,headingSize:ed.headingSize,bodySize:ed.bodySize,density:ed.density,dark:ed.dark,btn:ed.btn,imageShape:ed.imageShape,font:ed.font,headingFont:ed.headingFont,titleColor:ed.titleColor,heroTextAlign:ed.heroTextAlign,sections:ed.sections,visualStyle:ed.visualStyle,layoutVariant:ed.layoutVariant,items:(ed.items||[]).slice(0,15).map(x=>({cat:x.cat,name:x.name,price:x.price,desc:x.desc,img:x.img}))};
  const response=await fetch("/api/ai/site-edit",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({instruction,project})});
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.ok)throw new Error(data.error||"A edição por IA falhou.");
  const patch=data.patch||{};recordHistory("Antes da edição com IA");
  const stringFields=["title","tagline","description","aboutText","c1","c2","backgroundColor","textColor","surfaceColor","titleColor","font","headingFont","heroTextAlign","visualStyle","layoutVariant","density","btn","imageShape"];
  for(const k of stringFields)if(typeof patch[k]==="string")ed[k]=patch[k];
  for(const k of ["headingSize","bodySize","bannerPositionX","bannerPositionY","titleOffsetX","titleOffsetY"])if(Number.isFinite(Number(patch[k])))ed[k]=Number(patch[k]);
  if(typeof patch.dark==="boolean")ed.dark=patch.dark;
  if(Array.isArray(patch.sections))ed.sections=patch.sections;
  if(Array.isArray(patch.highlights))ed.highlights=patch.highlights.slice(0,4);
  if(Array.isArray(patch.faqItems))ed.faqItems=patch.faqItems.slice(0,5);
  if(Array.isArray(patch.items))ed.items=patch.items.slice(0,12).map((x,i)=>({...((ed.items||[])[i]||{img:""}),...x,img:(ed.items||[])[i]?.img||x.img||""}));
  ensureDesignProposals(ed);
  const selected=ed.designProposals?.[ed.selectedDesign||0];
  if(selected){
    if(typeof patch.font==="string")selected.font=patch.font;
    if(typeof patch.btn==="string")selected.shape=patch.btn;
    if(typeof patch.layoutVariant==="string")selected.hero=patch.layoutVariant;
    if(typeof patch.visualStyle==="string")selected.visualStyle=patch.visualStyle;
    if(typeof patch.c1==="string")selected.c1=patch.c1;
    if(typeof patch.c2==="string")selected.c2=patch.c2;
    if(typeof patch.dark==="boolean")selected.dark=patch.dark;
  }
  drawLivePreview();
  const changed=Object.keys(patch).filter(k=>k!=="items"||Array.isArray(patch.items));
  if(status)status.textContent=`${changed.length} propriedade(s) aplicada(s)${data.model?` (${data.model})`:""}. Confira a prévia; o rascunho salva automaticamente.`;
  setStatus("Alterações aplicadas à prévia e salvas como rascunho automático. Revise antes de publicar.");scheduleAutosave();
 }catch(err){if(status)status.textContent=err.message||"Não foi possível editar com IA.";}
 finally{button.disabled=false;button.textContent="✨ Gerar alterações com IA"}
}
function tabFuncoes(){ensureBusinessData(ed);let h='<div class="creator-intro"><div><span class="eyebrow-ui">V11 · MOTOR DO NEGÓCIO</span><h3>Funções de '+esc(labels[ed.type]||"estabelecimento")+'</h3><p>O Radar escolheu módulos de acordo com o tipo de negócio. Ative ou desative o que realmente existe no estabelecimento.</p></div><button type="button" class="primary" data-act="auto-functions">✨ Reaplicar funções do tipo</button></div><div class="feature-grid">';(ed.modules||[]).forEach(function(m,i){h+='<label class="feature-card '+(m.on?"selected":"")+'"><div><strong>'+esc(MODULE_LABELS[m.k]||m.k)+'</strong><span>'+esc(FEATURE_DESCS[m.k]||"Função configurável.")+'</span></div><input type="checkbox" data-module="'+i+'" '+(m.on?"checked":"")+'></label>'});h+='</div>';if(moduleOn(ed,"deliveryMode"))h+='<div class="suggestion-note"><b>Modo Entregador ativado:</b> a prévia terá cardápio com fotos, carrinho, dados do cliente, escolha de entrega/retirada e envio do pedido para o WhatsApp cadastrado. Confira preços, disponibilidade e taxa de entrega antes de publicar.</div>';if(moduleOn(ed,"booking")||moduleOn(ed,"reservations")||moduleOn(ed,"orders"))h+='<div class="suggestion-note"><b>Automação V11:</b> os formulários públicos montam a mensagem e abrem o WhatsApp. Isso já funciona sem servidor; confirmação de horário/reserva continua dependendo do estabelecimento.</div>';const addRows=function(key,fields,label,addLabel){if(!moduleOn(ed,key))return"";let out='<section class="editor-group"><h4>'+label+'</h4>';const maps={staff:[["name","Nome"],["role","Função"],["specialty","Especialidade"]],services:[["name","Serviço"],["price","Preço"],["duration","Duração"],["desc","Descrição"]],plans:[["name","Plano"],["price","Preço"],["desc","Descrição"]],classes:[["name","Modalidade"],["days","Dias"],["time","Horário"]],rooms:[["name","Acomodação"],["price","Diária"],["desc","Descrição"]],specialties:[["name","Especialidade"],["desc","Descrição"]]};(ed[fields]||[]).forEach(function(x,i){out+='<div class="row">';(maps[fields]||[]).forEach(function(f){out+=mini(fields+'.'+i+'.'+f[0],f[1])});out+='<button type="button" data-act="del" data-l="'+fields+'" data-i="'+i+'">🗑️</button></div>'});out+='<button type="button" data-act="add" data-l="'+fields+'">➕ '+addLabel+'</button></section>';return out};h+=addRows("staff","staff","Profissionais","Adicionar profissional");h+=addRows("services","services","Serviços","Adicionar serviço");h+=addRows("plans","plans","Planos","Adicionar plano");h+=addRows("classes","classes","Aulas / horários","Adicionar aula");h+=addRows("rooms","rooms","Acomodações","Adicionar acomodação");h+=addRows("specialties","specialties","Especialidades","Adicionar especialidade");return h;}
function tabConteudo(){
 const T=TPL[tplKey(ed.type)];
 return `<div class="suggestion-note"><b>Cardápio e catálogo:</b> cadastre apenas produtos, preços e informações confirmados pelo estabelecimento. Controle disponibilidade e estoque nesta área.</div><h4>${T.kind}</h4><div class="product-editor-list">${ed.items.map((it,i)=>`<article class="product-editor-card"><div class="product-editor-fields">${mini(`items.${i}.cat`,"Categoria")}${mini(`items.${i}.name`,"Nome do produto")}${mini(`items.${i}.price`,"Preço (R$)")}${mini(`items.${i}.desc`,"Descrição")}</div><div class="admin-grid"><label>Disponível no cardápio<select data-p="items.${i}.active"><option value="true" ${it.active!==false?"selected":""}>Sim</option><option value="false" ${it.active===false?"selected":""}>Não</option></select></label><label>Controlar estoque<select data-p="items.${i}.trackStock"><option value="false" ${!it.trackStock?"selected":""}>Não</option><option value="true" ${it.trackStock?"selected":""}>Sim</option></select></label><label>Quantidade em estoque<input type="number" min="0" max="99999" data-p="items.${i}.stock" value="${Math.max(0,Number(it.stock)||0)}"></label></div><div class="product-editor-image">${it.img?`<img class="editor-item-thumb" src="${esc(it.img)}" alt="Foto de ${esc(it.name||'produto')}" loading="lazy">`:`<div class="product-image-placeholder">Sem foto do produto</div>`}<div class="product-editor-actions"><button type="button" class="primary" data-act="ai-product" data-i="${i}">✨ Gerar foto do produto com IA</button><label class="secondary image-change-control">📷 Enviar foto<input type="file" accept="image/*" data-file="items.${i}.img"></label><input class="full" data-p="items.${i}.img" placeholder="Ou cole a URL da foto" value="${it.img&&it.img.startsWith("data:")?"(imagem enviada)":esc(it.img||"")}" ${it.img&&it.img.startsWith("data:")?"readonly":""}></div></div><button type="button" data-act="del" data-l="items" data-i="${i}">Remover produto</button></article>`).join("")}</div><div class="actions"><button type="button" data-act="add" data-l="items">➕ Adicionar produto</button></div><p class="hint">O controle de estoque nesta etapa permite cadastrar quantidades e disponibilidade. A baixa automática será aplicada na etapa de pedidos pelo próprio site, com validação do servidor.</p>`;
}
function galleryOptions(selected){const g=(ed.gallery||[]).filter(Boolean);return '<option value="">Automático</option>'+g.map((x,i)=>'<option value="'+esc(x)+'" '+(x===selected?'selected':'')+'>Imagem da galeria '+(i+1)+'</option>').join('')}
function tabDesign(){ensureDesignProposals(ed);const roles=imageRoles(ed.type);return `<div class="design-intro"><span class="eyebrow-ui">④ DESIGNER V14</span><h3>Designer original preservado + 3 propostas</h3><p>As funções antigas continuam. Escolha uma proposta e ajuste quatro controles que mudam a prévia de verdade.</p></div><div class="design-proposal-grid">${ed.designProposals.map((d,di)=>`<article class="design-proposal ${ed.selectedDesign===di?'selected':''}"><div class="proposal-head"><div><strong>${esc(d.name)}</strong><span>4 imagens · ${esc(roles.join(' · '))}</span></div><button type="button" class="${ed.selectedDesign===di?'primary':''}" data-act="select-design" data-di="${di}">${ed.selectedDesign===di?'✓ Selecionado':'Usar este design'}</button></div><div class="proposal-controls"><label>Tipografia<select data-design-control="font" data-di="${di}">${FONTS.map(f=>`<option value="${esc(f)}" ${d.font===f?'selected':''}>${esc(f)}</option>`).join('')}</select></label><label>Formato das imagens<select data-design-control="shape" data-di="${di}">${[['round','Arredondado'],['square','Quadrado'],['pill','Pílula']].map(([v,t])=>`<option value="${v}" ${d.shape===v?'selected':''}>${t}</option>`).join('')}</select></label><label>Estrutura<select data-design-control="hero" data-di="${di}">${Object.entries(LAYOUTS).map(([v,t])=>`<option value="${v}" ${d.hero===v?'selected':''}>${esc(t)}</option>`).join('')}</select></label><label>Estilo<select data-design-control="style" data-di="${di}">${Object.entries(VISUAL_STYLES).map(([v,t])=>`<option value="${v}" ${d.visualStyle===v?'selected':''}>${esc(t.name)}</option>`).join('')}</select></label></div><div class="design-images">${d.images.map((im,slot)=>`<label class="design-slot"><span>${slot+1}. ${esc(roles[slot])}</span><select data-design-image="${slot}" data-di="${di}">${galleryOptions(im)}</select>${im?`<img src="${esc(im)}" alt="">`:'<div class="image-placeholder">Sem imagem</div>'}</label>`).join('')}</div></article>`).join('')}</div><div class="design-gallery-note"><b>🖼️ Galeria:</b> cada quadro pode receber uma imagem da galeria. As propostas usam conjuntos/ordens diferentes quando existem imagens suficientes.</div><section class="visual-custom-panel"><h4>🎨 Personalização direta do site</h4><p>Estas opções alteram o site real e são salvas junto com o projeto.</p><div class="admin-grid">${colorInp("c1","Cor principal",ed.c1||"#d89b3d")}${colorInp("c2","Cor secundária",ed.c2||"#191919")}${colorInp("backgroundColor","Fundo da página",ed.backgroundColor||(ed.dark?"#0b0b0d":"#f5f2ed"))}${colorInp("textColor","Cor dos textos",ed.textColor||(ed.dark?"#f5f2ec":"#171717"))}${colorInp("surfaceColor","Fundo dos cartões e seções",ed.surfaceColor||(ed.dark?"#151518":"#ffffff"))}${sel("font","Família da fonte",FONTS.map(f=>[f,f]))}${sel("headingFont","Fonte dos títulos",[["","Igual à fonte do texto"],...FONTS.map(f=>[f,f])])}${colorInp("titleColor","Cor do título principal",ed.titleColor||"#ffffff")}${sel("imageShape","Formato das imagens",[["round","Arredondadas"],["square","Retas / quadradas"],["pill","Arredondadas fortes"]])}<label>Tamanho dos títulos <output id="headingSizeValue">${Number(ed.headingSize)||64}px</output><input type="range" min="32" max="88" step="1" data-p="headingSize" value="${Number(ed.headingSize)||64}"></label><label>Tamanho do texto <output id="bodySizeValue">${Number(ed.bodySize)||16}px</output><input type="range" min="12" max="24" step="1" data-p="bodySize" value="${Number(ed.bodySize)||16}"></label><label>Imagem principal (URL)<input data-p="banner" value="${esc(ed.banner||"")}" placeholder="https://..." /></label><label class="secondary" style="margin:0">📷 Enviar imagem principal<input type="file" accept="image/*" data-file="banner"></label><button type="button" data-act="ai-image" data-role="hero">✨ Gerar imagem original com IA</button></div><p class="hint">Depois de ajustar, abra a aba Prévia para conferir. Use “Salvar” ou “Salvar e publicar” para gravar as mudanças.</p></section><details><summary>⚙️ Controles originais avançados</summary><div class="style-grid">${Object.entries(VISUAL_STYLES).map(([id,v])=>`<button type="button" data-act="style" data-v="${id}" class="style-card ${ed.visualStyle===id?'selected':''}"><strong>${v.name}</strong><span>${v.desc}</span></button>`).join('')}</div><div class="admin-grid">${sel("layoutVariant","Hero / composição",Object.entries(LAYOUTS))}${sel("density","Ritmo",[["comfortable","Confortável"],["compact","Compacto"]])}${sel("btn","Botões",[["pill","Arredondados"],["round","Suaves"],["square","Quadrados"]])}${sel("font","Fonte",FONTS.map(f=>[f,f]))}${sel("dark","Tema",[["false","Claro"],["true","Escuro"]])}${inp("c1","Cor principal","color")}${inp("c2","Cor secundária","color")}</div></details><section class="editor-group"><h4>Galeria do projeto</h4>${ed.gallery.map((g,i)=>`<div class="row two"><input data-p="gallery.${i}" placeholder="URL da imagem" value="${g.startsWith('data:')?'(imagem enviada)':esc(g)}" ${g.startsWith('data:')?'readonly':''}><button type="button" data-act="up" data-l="gallery" data-i="${i}" ${i===0?'disabled':''} aria-label="Mover imagem para cima">↑</button><button type="button" data-act="down" data-l="gallery" data-i="${i}" ${i===ed.gallery.length-1?'disabled':''} aria-label="Mover imagem para baixo">↓</button><button type="button" data-act="del" data-l="gallery" data-i="${i}">🗑️</button></div>`).join('')}<div class="actions"><button type="button" data-act="add" data-l="gallery">➕ Adicionar imagem</button><label class="secondary" style="margin:0">📷 Enviar imagem<input type="file" accept="image/*" data-file="gallery.new" hidden></label><button type="button" data-act="ai-image" data-role="gallery">✨ Gerar imagem para galeria</button><button type="button" data-act="variant">🔄 Variar composição</button><button type="button" data-act="images">🖼️ Reorganizar imagens</button></div></section>`}
function tabHistorico(){
 const history=Array.isArray(ed.history)?ed.history:[];
 const rows=history.slice().reverse().map(function(h){
  const i=history.indexOf(h);
  const when=h.savedAt?new Date(h.savedAt).toLocaleString("pt-BR"):"";
  return `<article class="platform"><div><h3>${esc(h.label||"Alteração")}</h3><p class="hint">${esc(when)} · ${esc(h.project?.name||ed.name||"")}</p></div><div class="links plat-actions"><button type="button" data-act="restore-history" data-i="${i}">↺ Restaurar esta versão</button></div></article>`;
 }).join("");
 return `<section class="editor-group"><h4>↺ Histórico de alterações</h4><p class="hint">O editor salva automaticamente e guarda até 10 versões recentes deste site (com limite de tamanho). Restaurar não apaga o histórico: a versão atual entra como “Antes de restaurar”.</p>${rows||'<p class="hint">Nenhuma versão guardada ainda. Edite algo e o salvamento automático cria a primeira.</p>'}</section>`;
}
function tabPrevia(){return`<div class="actions"><button type="button" data-act="dev" data-v="mobile" class="${dev==="mobile"?'primary':''}" aria-pressed="${dev==="mobile"}">📱 Celular (390px)</button><button type="button" data-act="dev" data-v="desktop" class="${dev==="desktop"?'primary':''}" aria-pressed="${dev==="desktop"}">🖥️ Computador (largura total)</button></div><p class="hint">A prévia ao lado acompanha o mesmo tamanho. No celular, confira rolagem e toque antes de publicar.</p><div class="frame-wrap"><iframe id="frame" title="Prévia do site" style="width:${dev==="mobile"?"390px":"100%"};max-width:100%"></iframe></div>`}

function tabFinal(){const pub=publicSiteLinkFor(ed);const domain=String(ed.domain||"");return `<section class="visual-custom-panel"><span class="eyebrow-ui">ETAPA FINAL · V18</span><h3>Prévia pública, revisão e salvamento</h3><p>Gere a prévia pública para ver o site real servido pelo Radar, e não apenas uma simulação local. Depois revise o conteúdo e salve o projeto para voltar ao início e preparar o próximo cliente.</p><div class="actions"><button type="button" class="primary public-preview-main-cta" data-act="public-preview">🌐 Gerar e mostrar prévia pública</button><button type="button" data-act="review-site">🔎 Revisar site e sugestões</button><button type="button" data-act="save-client">💾 Salvar cliente e começar outro</button></div><div id="siteReviewResults" class="suggestion-note" hidden></div><div id="publicPreviewStatus" class="suggestion-note" hidden></div><div id="publicPreviewWrap" hidden><h4>Prévia pública real</h4><p><a id="publicPreviewLink" href="${esc(pub)}" target="_blank" rel="noopener">${esc(pub)}</a></p><div class="frame-wrap public-preview-frame"><iframe id="publicPreviewFrame" title="Prévia pública do site" loading="lazy"></iframe></div></div></section><section class="visual-custom-panel"><h4>🌍 Domínio e hospedagem</h4><p><b>Hospedagem atual:</b> Radar/Render em <a href="${esc(pub)}" target="_blank" rel="noopener">${esc(pub)}</a>. O domínio personalizado aponta para o Radar e abre este site na raiz.</p><label>Domínio personalizado<input data-p="domain" value="${esc(domain)}" placeholder="www.seunegocio.com.br" autocomplete="off"></label><div class="actions"><button type="button" data-act="save-domain">💾 Cadastrar domínio</button><button type="button" data-act="verify-domain">🔎 Verificar DNS e HTTPS</button><button type="button" data-act="remove-domain" class="danger">Remover domínio</button></div><div id="domainPanel" class="suggestion-note"><p class="hint">Consultando o cadastro do domínio no servidor…</p></div><h4>🤖 Domínio automático (registrar e conectar sozinho)</h4><p class="hint">Busque um nome, veja disponibilidade e preço e registre: o Radar registra, aponta o DNS e conecta neste site sem trabalho manual. É este mesmo caminho que o pagamento confirmado vai disparar sozinho quando a parte de pagamento existir; por enquanto só o dono dispara aqui. Registro gasta dinheiro de verdade e não tem reembolso.</p><label>Nome para buscar<input id="autoDomainQuery" placeholder="cantinadobairro ou cantinadobairro.com" autocomplete="off"></label><div class="actions"><button type="button" data-act="search-domain">🔎 Buscar disponibilidade e preço</button></div><div id="autoDomainResults" class="suggestion-note"><p class="hint">Nenhuma busca ainda.</p></div><label><input type="checkbox" id="autoRepublishToggle" ${ed.autoRepublish?"checked":""}> Republicar automaticamente ao salvar (só depois da primeira publicação; desligado por padrão)</label><p class="hint">No caminho manual, comprar o domínio, criar os registros DNS e adicionar o domínio na hospedagem são passos externos guiados. No domínio automático abaixo, o Radar registra e aponta o DNS sozinho; o certificado HTTPS continua dependendo da hospedagem/propagação e só é marcado ativo depois da verificação.</p><p><b>Status:</b> ${ed.published?"Site publicado":"Prévia/rascunho — publique para o domínio abrir o site"}</p></section>`}
function reviewCurrentSite(){const checks=[];const add=(ok,title,detail)=>checks.push({ok,title,detail});add(!!String(ed.name||"").trim(),"Nome do negócio",ed.name?"Nome informado.":"Adicione o nome do negócio.");add(!!String(ed.title||"").trim(),"Título principal",ed.title?"Título informado.":"Defina um título claro para a página inicial.");add(!!String(ed.description||"").trim(),"Descrição",ed.description?"Descrição informada.":"Adicione uma descrição curta do negócio e seus diferenciais.");add(!!String(ed.phone||ed.whatsapp||"").trim(),"Contato",ed.phone||ed.whatsapp?"Telefone/WhatsApp informado.":"Adicione telefone ou WhatsApp para facilitar o contato.");add(!!String(ed.address||"").trim(),"Endereço",ed.address?"Endereço informado.":"Se o negócio recebe público, informe o endereço.");const images=[ed.banner,...(ed.gallery||[]),...(ed.items||[]).map(x=>x.img)].filter(x=>typeof x==="string"&&x.trim());add(images.length>0,"Imagens",images.length?`${images.length} referência(s) de imagem encontradas. Confirme se carregam corretamente.`:"Adicione fotos reais do negócio, produtos ou serviços.");const suggestions=(ed.items||[]).some(x=>/sugestão|confirme|exemplo/i.test([x.name,x.desc,x.price].join(" ")));add(!suggestions,"Conteúdo de exemplo",suggestions?"Alguns itens ainda parecem sugestões. Confirme nomes, descrições e preços antes de publicar.":"Não foram detectados marcadores comuns de conteúdo sugerido nos itens.");add(!!String(ed.domain||"").trim(),"Domínio personalizado",ed.domain?"Domínio preenchido; a conexão DNS ainda precisa ser confirmada.":"Opcional: registre um domínio e configure DNS se quiser um endereço próprio.");return checks}
function showSiteReview(){const el=$("siteReviewResults");if(!el)return;const checks=reviewCurrentSite();el.hidden=false;el.innerHTML=`<h4>Resultado da revisão (${checks.filter(x=>x.ok).length}/${checks.length} verificações atendidas)</h4><ul>${checks.map(x=>`<li><b>${x.ok?"✓":"!"} ${esc(x.title)}:</b> ${esc(x.detail)}</li>`).join("")}</ul><p>Esta é uma revisão automática preliminar dos dados do projeto; não substitui testes reais de todos os links, formulários, dispositivos e imagens após publicação.</p>`}
async function saveClientAndReset(){const p=persistEd();if(!p)return;const sale=sales.find(s=>String(s.platformId||s.businessId)===String(p.id)||s.name===p.name);if(sale){sale.platformId=p.id;sale.businessId=p.id;sale.stage="find";sale.updatedAt=new Date().toISOString();saveSales()}await persistServerState();$("editorDialog").close();tab="dados";renderSalesPipeline();renderPlatforms();$("salesPipeline")?.scrollIntoView({behavior:"smooth",block:"start"});setStatus(`Cliente ${p.name} salvo. O passo a passo voltou ao início; o projeto ficou em “Meus sites”.`)}

function drawFrame(){const f=$("frame");if(f)f.srcdoc=fullDoc(ed);drawLivePreview()}
function drawLivePreview(){const f=$("editorLivePreview");if(!f||!ed)return;f.srcdoc=fullDoc(ed);f.style.width=dev==="mobile"?"390px":"100%";f.style.maxWidth=dev==="mobile"?"390px":"100%";f.style.minWidth="0";const st=$("canvasStatus");if(st)st.textContent=dev==="mobile"?"Prévia · celular":"Prévia · desktop";document.querySelectorAll(".canvas-device button").forEach(b=>b.classList.toggle("active",b.dataset.v===dev))}
function readImg(file,max=900){return new Promise((ok,bad)=>{const r=new FileReader();r.onload=()=>{const im=new Image();im.onload=()=>{const s=Math.min(1,max/Math.max(im.width,im.height)),c=document.createElement("canvas");c.width=im.width*s;c.height=im.height*s;c.getContext("2d").drawImage(im,0,0,c.width,c.height);ok(c.toDataURL("image/jpeg",.72))};im.onerror=bad;im.src=r.result};r.onerror=bad;r.readAsDataURL(file)})}
const NEW={items:()=>({cat:"",name:"",price:"",desc:"",img:"",active:true,trackStock:false,stock:0,options:[]}),gallery:()=>"",reviews:()=>({name:"",stars:"5",text:""}),staff:()=>({name:"",role:"",specialty:"",img:""}),services:()=>({name:"",price:"",duration:"",desc:"",img:""}),plans:()=>({name:"",price:"",desc:""}),classes:()=>({name:"",days:"",time:"",desc:""}),rooms:()=>({name:"",price:"",desc:"",img:""}),specialties:()=>({name:"",desc:""})};
$("edBody").addEventListener("change",e=>{const el=e.target;if(el.dataset.sectionToggle!=null){const i=+el.dataset.sectionToggle;if(ed.sections&&ed.sections[i])ed.sections[i].on=el.checked;renderTab();scheduleAutosave();return}if(el.dataset.module!=null){const i=+el.dataset.module;ed.modules[i].on=el.checked;renderTab();scheduleAutosave();return}if(el.dataset.designControl!=null){changeDesignControl(ed,+el.dataset.di,el.dataset.designControl,el.value);renderTab();scheduleAutosave();return}if(el.dataset.designImage!=null){updateDesignImage(ed,+el.dataset.di,+el.dataset.designImage,el.value);renderTab();scheduleAutosave();return}});
$("edBody").addEventListener("input",e=>{const el=e.target,p=el.dataset.p;if(!p||el.readOnly)return;let v=el.type==="checkbox"?el.checked:el.value;if(["headingSize","bodySize"].includes(p)||/^items\.\d+\.stock$/.test(p))v=Number(v);if(p==="dark"||/^items\.\d+\.(active|trackStock)$/.test(p))v=v==="true";setP(ed,p,v);if(p==="headingSize"){$("headingSizeValue").textContent=v+"px"}if(p==="bodySize"){$("bodySizeValue").textContent=v+"px"}const out=el.closest("label")?.querySelector("output");if(out)out.textContent=v+(el.dataset.p==="bannerPositionX"||el.dataset.p==="bannerPositionY"?"%":(["headingSize","bodySize","titleOffsetX","titleOffsetY","descriptionOffsetX","descriptionOffsetY"].includes(el.dataset.p)?"px":""));if(p==="level"){ed.sections=sectionsForLevel(v);renderTab()}drawLivePreview();if(tab==="previa")drawFrame();scheduleAutosave()});
$("edBody").addEventListener("change",async e=>{const el=e.target;if(el.dataset.p==="dark")setP(ed,"dark",el.value==="true");if(!el.dataset.file||!el.files[0])return;try{if(el.dataset.file==="gallery.multi"){for(const f of [...el.files].slice(0,8)){const data=await readImg(f,800);ed.gallery.push(data)}renderTab();drawLivePreview();setStatus("Imagens adicionadas à galeria.");scheduleAutosave();el.value="";return}const url=await readImg(el.files[0],el.dataset.file==="banner"?1200:800);if(el.dataset.file==="gallery.new")ed.gallery.push(url);else if(el.dataset.file==="banner"){ed.banner=url;ensureDesignProposals(ed);const d=ed.designProposals[ed.selectedDesign];if(d)d.images[0]=url;ed.designImages=[...(d?.images||[])];}else setP(ed,el.dataset.file,url);renderTab();if(tab==="previa")drawFrame();setStatus("Imagem atualizada. Salve o projeto para manter a alteração.")}catch{alert("Não foi possível ler a imagem.")}});
window.addEventListener('message',async function(e){const f=$('editorLivePreview');if(!f||e.source!==f.contentWindow||!e.data||e.data.source!=='radar-direct-editor')return;const d=e.data;const hint=$('directEditHint');if(d.action==='select'){if(hint)hint.textContent=(d.kind==='title'?'Título selecionado':'Descrição selecionada')+' — edite diretamente; arraste para mover.';const sz=$('directTextSize'),co=$('directTextColor'),al=$('directTextAlign');if(sz)sz.value=d.kind==='title'?(Number(ed.headingSize)||64):(Number(ed.bodySize)||16);if(co)co.value=d.kind==='title'?(ed.titleColor||'#ffffff'):(ed.descriptionColor||'#ffffff');if(al)al.value=ed.heroTextAlign||'left';window.radarDirectSelectedKind=d.kind;return}if(d.action==='text'){const v=String(d.text||'').trim().slice(0,3000);if(d.kind==='title')ed.title=v;else if(d.kind==='description')ed.description=v;drawLivePreview();setStatus('Texto atualizado na prévia. Salve o rascunho para manter a alteração.');return}if(d.action==='move'){const x=Math.max(-180,Math.min(180,Number(d.dx)||0)),y=Math.max(-140,Math.min(140,Number(d.dy)||0));if(d.kind==='title'){ed.titleOffsetX=Math.max(-180,Math.min(180,(Number(ed.titleOffsetX)||0)+x));ed.titleOffsetY=Math.max(-140,Math.min(140,(Number(ed.titleOffsetY)||0)+y))}else{ed.descriptionOffsetX=Math.max(-180,Math.min(180,(Number(ed.descriptionOffsetX)||0)+x));ed.descriptionOffsetY=Math.max(-140,Math.min(140,(Number(ed.descriptionOffsetY)||0)+y))}drawLivePreview();setStatus('Posição atualizada. Salve o rascunho para manter a alteração.');return}if(d.action==='select-image'){if(hint)hint.textContent='Imagem principal selecionada. Use “Trocar imagem” abaixo da prévia.'}});
function applyDirectTextStyle(){const kind=window.radarDirectSelectedKind;if(!kind)return;const size=Number($('directTextSize')?.value)||16,color=$('directTextColor')?.value||'#ffffff',align=$('directTextAlign')?.value||'left';if(kind==='title'){ed.headingSize=size;ed.titleColor=color}else{ed.bodySize=Math.max(12,Math.min(24,size));ed.descriptionColor=color}ed.heroTextAlign=align;drawLivePreview();setStatus('Estilo aplicado ao texto selecionado. Salve o rascunho para manter a alteração.')}
$('directTextSize')?.addEventListener('input',applyDirectTextStyle);$('directTextColor')?.addEventListener('input',applyDirectTextStyle);$('directTextAlign')?.addEventListener('change',applyDirectTextStyle);
$('directEditBar')?.addEventListener('click',e=>{const b=e.target.closest('[data-direct]');if(!b)return;const input=$('directImageInput');if(input){input.dataset.directTarget=b.dataset.direct;input.click()}});
$('directImageInput')?.addEventListener('change',async e=>{const file=e.target.files&&e.target.files[0];if(!file)return;try{const data=await readImg(file,1400);if(e.target.dataset.directTarget==='add-image'){ed.gallery=Array.isArray(ed.gallery)?ed.gallery:[];ed.gallery.push(data)}else{ed.banner=data;ensureDesignProposals(ed);const d=ed.designProposals[ed.selectedDesign];if(d)d.images[0]=data;ed.designImages=[...(d?.images||[])];}drawLivePreview();if(tab==='manual')renderTab();setStatus('Imagem atualizada. Salve o rascunho para manter a alteração.')}catch(err){alert('Não foi possível carregar essa imagem.')}e.target.value=''});
async function generateProductImage(index,button=null){
 const item=ed.items?.[index];if(!item)return;
 if(!String(item.name||"").trim()){alert("Preencha o nome do produto antes de gerar a foto.");return;}
 const buttons=[...document.querySelectorAll('[data-act="ai-product"]')];buttons.forEach(x=>x.disabled=true);if(button)button.textContent="⏳ Gerando foto…";
 setStatus(`Criando uma foto para “${item.name}”. Isso pode levar alguns segundos…`);
 try{
  const r=await fetch("/api/ai/generate-image",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({type:ed.type,role:"product",subject:ed.name,productName:item.name,productDescription:item.desc||"",productCategory:item.cat||""})});
  const d=await r.json().catch(()=>({}));if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível gerar a foto do produto.");
  ed.items[index].img=d.dataUrl;renderTab();drawLivePreview();setStatus(`Foto criada para “${item.name}” e aplicada ao card do produto. Salve o rascunho para manter a alteração.`);
 }catch(err){setStatus(err.message||"Falha ao gerar foto do produto.",true);alert((err.message||"Falha ao gerar foto do produto.")+"\n\nConfira a configuração CLOUDFLARE_API_TOKEN e a permissão Workers AI: Run no Render.")}
 finally{buttons.forEach(x=>x.disabled=false);}
}

async function generateSiteImage(role="hero",button=null){
 const buttons=[...document.querySelectorAll('[data-act="ai-image"]')];buttons.forEach(x=>x.disabled=true);if(button)button.textContent="⏳ Gerando imagem…";setStatus("Criando uma imagem original para este negócio. Isso pode levar alguns segundos…");
 try{
  const r=await fetch("/api/ai/generate-image",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({type:ed.type,role:role==="gallery"?"gallery":"hero",subject:ed.name})});
  const d=await r.json().catch(()=>({}));if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível gerar a imagem.");
  if(role==="gallery"){ed.gallery=Array.isArray(ed.gallery)?ed.gallery:[];ed.gallery.unshift(d.dataUrl);ed.gallery=ed.gallery.slice(0,12)}else{ed.banner=d.dataUrl;ensureDesignProposals(ed);const proposal=ed.designProposals[ed.selectedDesign];if(proposal)proposal.images[0]=d.dataUrl;ed.designImages=[...(proposal?.images||[])];}
  renderTab();drawLivePreview();setStatus(`Imagem original gerada e aplicada ao rascunho. ${d.remainingToday!==undefined?`Limite local aproximado restante hoje: ${d.remainingToday}. `:""}Salve o projeto para manter a imagem.`);
 }catch(err){setStatus(err.message||"Falha ao gerar imagem.",true);alert((err.message||"Falha ao gerar imagem.")+"\n\nSe for erro de permissão, confira no Render se CLOUDFLARE_API_TOKEN tem Workers AI: Run e se CLOUDFLARE_ACCOUNT_ID está correto.")}
 finally{buttons.forEach(x=>x.disabled=false);}
}

$("editorDialog").addEventListener("click",e=>{const b=e.target.closest("[data-act]");if(!b)return;const a=b.dataset.act,i=+b.dataset.i,l=b.dataset.l;
 if(a==="ai-apply"){applyAISiteEdit(b);return}else if(a==="tab"){tab=b.dataset.v;renderTab()}else if(a==="dev"){dev=b.dataset.v;renderTab()}else if(a==="auto-functions"){ed.modules=defaultModules(ed.type);ensureBusinessData(ed);renderTab();setStatus("Funções recomendadas reaplicadas para este tipo de negócio.")}
 else if(a==="add"){ed[l].push(NEW[l]());renderTab()}else if(a==="del"){if(!confirm("Remover este item do site? A versão anterior fica no histórico do editor."))return;ed[l].splice(i,1);renderTab()}
 else if((a==="up"||a==="down")&&i>=0){const arr=ed[l];if(Array.isArray(arr)){const j=a==="up"?i-1:i+1;if(j>=0&&j<arr.length){[arr[i],arr[j]]=[arr[j],arr[i]];renderTab();drawLivePreview()}}}
 else if(a==="preset"){const p=PRESETS.find(x=>x.id===b.dataset.v);Object.assign(ed,{c1:p.c1,c2:p.c2,font:p.font,dark:p.dark});renderTab()}
 else if(a==="select-design"){applyDesignProposal(ed,+b.dataset.di);renderTab();setStatus("Proposta de design aplicada à prévia.")}
 else if(a==="style"){ed.visualStyle=b.dataset.v;if(b.dataset.v==="premium")ed.dark=true;if(b.dataset.v==="minimal")ed.dark=false;renderTab()}
 else if(a==="variant"){rotateVariant(ed);rotateSiteImages(ed);repairImageRepetition(ed);renderTab()}
 else if(a==="images"){repairImageRepetition(ed);renderTab();setStatus("Imagens reorganizadas: o Radar evita repetir a mesma foto no site.")}
 else if(a==="open-local-preview"){save();previewId=ed.id;drawPreview();$("previewDialog")?.showModal()}
else if(a==="open-public-demo"){const u=demoLinkFor(ed);if(u)window.open(u,"_blank","noopener");else alert("Envie a demonstração ao cliente primeiro para gerar o link público.")}
else if(a==="open-public-site"){const p=persistEd();if(p)publish(p.id).then(ok=>{if(ok)window.open(publicSiteLinkFor(p),"_blank","noopener")})}
else if(a==="copy-public"){const p=persistEd();if(p)publish(p.id).then(ok=>{if(ok){b.textContent="✓ Link copiado";setTimeout(()=>b.textContent=demoLinkFor(ed)?"📋 Copiar link da demonstração":"📋 Copiar link público",1200)}})}
 else if(a==="send-demo"){sendDemo(ed.id)}
 else if(a==="review-site"){showSiteReview()}
 else if(a==="public-preview"){const p=persistEd();if(p){const u=publicSiteLinkFor(p),status=$("publicPreviewStatus"),wrap=$("publicPreviewWrap"),frame=$("publicPreviewFrame"),link=$("publicPreviewLink");if(status){status.hidden=false;status.textContent="Salvando o projeto e verificando a prévia pública no servidor…"}Promise.resolve(publishPublicRegistry(p,"preview")).then(async ok=>{if(!ok){if(status)status.textContent="O servidor não confirmou a prévia pública. O projeto continua salvo localmente; confira a conexão e tente novamente.";return}const saved=await persistServerState();if(status)status.textContent=saved?"Prévia pública confirmada. Abaixo está o site servido pelo Radar.":"A prévia pública foi registrada, mas a sincronização do cadastro não foi confirmada.";if(link){link.href=u;link.textContent=u}if(frame){frame.src=u+"?preview="+Date.now()}if(wrap)wrap.hidden=false})}}
 else if(a==="save-client"){saveClientAndReset()}
 else if(a==="save-domain"){saveSiteDomainFromEditor()}
 else if(a==="verify-domain"){verifySiteDomainFromEditor()}
 else if(a==="search-domain"){searchAutoDomain()}
 else if(a==="remove-domain"){if(confirm("Remover o domínio personalizado deste site? O site continua no endereço do Radar.")){ed.domain="";saveSiteDomainFromEditor(true)}}
 else if(a==="ai-image"){generateSiteImage(b.dataset.role||"hero",b)}else if(a==="ai-product"){generateProductImage(i,b)}
 else if(a==="auto"){if(ed.items.some(x=>x.name)&&!confirm("Substituir título, descrição, itens e visual pelo conteúdo automático do tipo?"))return;fillContent(ed);renderTab();setStatus("Conteúdo automático aplicado. Ajuste itens e preços de exemplo.")}});
/* ---------- V21.17.0: salvamento automático + histórico ---------- */
let autosaveTimer=null;
function setAutosaveStatus(text){const el=$("autosaveStatus");if(el)el.textContent=text;}
function editorProjectFingerprint(p){const copy={...(p||{})};delete copy.history;delete copy.updatedAt;return JSON.stringify(copy);}
function recordHistory(label){
 if(!ed)return;
 if(!Array.isArray(ed.history))ed.history=[];
 const fingerprint=editorProjectFingerprint(ed);
 const last=ed.history[ed.history.length-1];
 if(last&&editorProjectFingerprint(last.project)===fingerprint)return;
 const copy=JSON.parse(JSON.stringify(ed));delete copy.history;
 ed.history.push({id:"hist-"+Date.now()+"-"+Math.random().toString(36).slice(2,8),label:String(label||"Alteração").slice(0,80),savedAt:new Date().toISOString(),project:copy});
 while(ed.history.length>10)ed.history.shift();
 while(ed.history.length>1&&JSON.stringify(ed.history).length>1500000)ed.history.shift();
}
async function autosaveEditor(){
 if(!ed||!String(ed.name||"").trim()){setAutosaveStatus("Salvamento automático aguardando o nome do negócio.");return;}
 const i=platforms.findIndex(x=>x.id===ed.id);
 ed.updatedAt=new Date().toISOString();
 recordHistory("Salvamento automático");
 if(i<0)platforms.push(ed);else platforms[i]=ed;
 // V21.20.5: "salvo" só após confirmação do servidor; falha é visível.
 setAutosaveStatus("Salvando automaticamente…");
 const confirmed=await save();
 setAutosaveStatus(confirmed
  ?"✓ Salvo automaticamente às "+new Date().toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit",second:"2-digit"})
  :"⚠️ Salvo neste aparelho; o servidor NÃO confirmou. Confira a conexão/sessão e salve de novo.");
 if(typeof scheduleAutoRepublish==="function")scheduleAutoRepublish(ed);
}
function scheduleAutosave(){
 if(!ed)return;
 setAutosaveStatus("Alterações não salvas… salvando automaticamente.");
 clearTimeout(autosaveTimer);
 autosaveTimer=setTimeout(autosaveEditor,1200);
}
function persistEd(){if(!ed.name.trim()){alert("Informe o nome.");return null}const i=platforms.findIndex(x=>x.id===ed.id);if(i<0)platforms.push(ed);else platforms[i]=ed;const p=ed;recordHistory("Salvamento manual");setAutosaveStatus("Salvando…");save().then(ok=>setAutosaveStatus(ok?"✓ Salvo.":"⚠️ Salvo neste aparelho; o servidor NÃO confirmou. Confira a conexão/sessão e salve de novo."));return p}
$("editorDialog").addEventListener("click",e=>{
 const b=e.target.closest("[data-act]");if(!b||!ed)return;
 const a=b.dataset.act;
 if(a==="restore-history"){
  const history=Array.isArray(ed.history)?ed.history:[];
  const snap=history[+b.dataset.i];
  if(!snap||!snap.project)return;
  if(!confirm("Restaurar a versão \""+(snap.label||"anterior")+"\"? A versão atual fica guardada no histórico."))return;
  recordHistory("Antes de restaurar");
  const keptHistory=ed.history;
  ed=JSON.parse(JSON.stringify(snap.project));
  ed.history=keptHistory;
  renderTab();drawLivePreview();scheduleAutosave();
  setStatus("Versão restaurada. Confira a prévia; o salvamento automático grava em seguida.");
  return;
 }
 if(["add","del","up","down","preset","style","variant","images","select-design","auto-functions","auto"].includes(a))scheduleAutosave();
});
$("edPublicPreview").onclick=()=>{tab="final";renderTab();const action=$("editorDialog").querySelector('[data-act="public-preview"]');if(action)action.click()};
$("edSave").onclick=()=>{const p=persistEd();if(p){if(editorMode){ed=JSON.parse(JSON.stringify(p));drawLivePreview();setStatus("Rascunho salvo.")}else{$("editorDialog").close();openEditor(p,"adm")}}};
$("edPublish").onclick=()=>{const p=persistEd();if(p){if(editorMode){publish(p.id).then(ok=>{if(ok){ed=JSON.parse(JSON.stringify(platforms.find(x=>String(x.id)===String(p.id))||p));drawLivePreview()}})}else{$("editorDialog").close();publish(p.id)}}};
$("edClose").onclick=()=>{if(editorMode){location.href="/";return}$("editorDialog").close()};
/* ---------- V21.20.0: Radar comercial inteligente (leads) ---------- */
// CRM manual: cadastro/importação feitos pelo usuário, análise só dos dados
// cadastrados, pipeline/histórico manuais e site pré-preenchido em rascunho.
// Nenhum contato automático; "não informado" nunca vira fato.
let leads=[],leadsSummaryData=null,editingLeadId=null,leadSearchTimer=null;
const LEAD_STATUS_LABELS={novo:"Novo",contatado:"Contatado",respondeu:"Respondeu",proposta:"Proposta enviada",fechou:"Fechou",perdeu:"Perdeu",nao_abordar:"Não abordar"};
const LEAD_PRIORITY_LABELS={alta:"Alta",media:"Média",baixa:"Baixa"};
const LEAD_CHANNEL_LABELS={whatsapp:"WhatsApp",telefone:"Telefone",instagram:"Instagram",email:"E-mail",presencial:"Presencial",outro:"Outro"};
function leadPresenceText(value,absent){return value?esc(value):absent?"confirmado: não tem":"não informado"}
function leadTriText(value){return value==="sim"?"sim":value==="nao"?"confirmado: não":"não informado"}
function leadFiltersQuery(){
 const params=new URLSearchParams();
 const values={q:$("leadSearch")?.value.trim(),status:$("leadStatusFilter")?.value,priority:$("leadPriorityFilter")?.value,segment:$("leadSegmentFilter")?.value.trim(),neighborhood:$("leadNeighborhoodFilter")?.value.trim(),sort:$("leadSort")?.value};
 for(const [key,value] of Object.entries(values))if(value)params.set(key,value);
 return params.toString();
}
async function loadLeads(){
 const mount=$("leadsList");if(!mount||window.__RADAR_CUSTOM_SITE_ID__)return;
 try{
  const query=leadFiltersQuery();
  const r=await fetch(`/api/admin/leads${query?`?${query}`:""}`,{cache:"no-store"});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível carregar os leads.");
  leads=Array.isArray(d.leads)?d.leads:[];leadsSummaryData=d.summary||null;
  renderLeads();
  const status=$("leadsStatus");
  if(status)status.textContent=leads.length?`${leads.length} lead(s) nesta lista. Análise baseada só no cadastro; contato sempre manual.`:"Nenhum lead nesta lista. Cadastre uma empresa, importe sua lista ou salve um resultado da busca.";
 }catch(e){
  const status=$("leadsStatus");
  if(status)status.textContent=e.message||"Não foi possível carregar os leads.";
 }
}
function renderLeads(){
 const mount=$("leadsList");if(!mount)return;
 const summary=$("leadsSummary"),data=leadsSummaryData;
 if(summary&&data){
  const due=(data.proximosVencidos||0)+(data.proximosHoje||0);
  summary.innerHTML=`<div><strong>${data.total||0}</strong><span>leads cadastrados</span></div><div><strong>${data.byPriority?.alta||0}</strong><span>prioridade alta</span></div><div><strong>${due}</strong><span>próximos passos vencidos/hoje</span></div>`;
 }
 if(!leads.length){mount.innerHTML='<div class="empty">Nenhum lead encontrado com esses filtros.</div>';return}
 mount.innerHTML=leads.map(lead=>{
  const a=lead.analysis||{},priority=a.effectivePriority||"baixa";
  const badge={alta:"b-hi",media:"b-mid",baixa:"b-lo"}[priority]||"b-lo";
  const history=(lead.history||[]).slice().reverse();
  const next=lead.nextStep||{};
  return `<article class="card">
   <div class="card-title"><div><h3>${esc(lead.name)}</h3>
   <span class="chip">${esc(lead.segment||labels[lead.type]||"Segmento não informado")}</span>
   <span class="chip">${esc([lead.neighborhood,lead.city].filter(Boolean).join(" · ")||"Bairro não informado")}</span></div></div>
   <div style="margin-top:8px"><span class="badge ${badge}">Prioridade ${LEAD_PRIORITY_LABELS[priority]}${a.prioritySource==="manual"?" (manual)":""}</span><span class="badge b-lo">${esc(LEAD_STATUS_LABELS[lead.status]||lead.status)}</span><span class="badge b-warn">Presença ${a.presenceScore??0}/100</span><span class="badge b-lo">Cadastro ${a.completeness??0}% informado</span>${lead.siteId?'<span class="badge b-ok">Site vinculado (rascunho/projeto)</span>':""}</div>
   <div class="meta">📞 ${leadPresenceText(lead.phone,false)}<br>💬 WhatsApp: ${leadPresenceText(lead.whatsapp,lead.noWhatsapp)}<br>📷 Instagram: ${leadPresenceText(lead.instagram,lead.noInstagram)}<br>🌐 Site: ${leadPresenceText(lead.website,lead.noWebsite)}<br>📋 Cardápio online: ${lead.menuUrl?esc(lead.menuUrl):leadTriText(lead.onlineMenu)} · 💳 Pix/pagamento online: ${leadTriText(lead.onlinePayment)}<br>⭐ Nota: ${lead.rating!==null&&lead.rating!==undefined?esc(String(lead.rating).replace(".",","))+(lead.reviewsCount!==null&&lead.reviewsCount!==undefined?` (${lead.reviewsCount} avaliações)`:" (qtd. não informada)"):"não informada"}<br>📍 ${esc(lead.address||"Endereço não informado")}${next.nextStep||next.nextDate?`<br>⏭️ Próximo passo: ${esc(next.nextStep||"—")}${next.nextDate?` · ${esc(next.nextDate.split("-").reverse().join("/"))}`:""}`:""}</div>
   <div class="analysis"><b>🎯 Oportunidades (baseadas no cadastro)</b>
   ${(a.opportunities||[]).length?`<ul>${a.opportunities.map(o=>`<li><b>${esc(o.title)}</b> — ${esc(o.detail)}</li>`).join("")}</ul>`:"<p>Nenhuma oportunidade calculada dos dados cadastrados.</p>"}
   <small>${esc(a.note||"")}</small>
   <details><summary>Como a pontuação ${a.presenceScore??0}/100 foi calculada</summary><ul>${(a.items||[]).map(item=>`<li><b>${esc(item.label)}: ${item.points}/${item.max}</b> — ${esc(item.reason)}</li>`).join("")}</ul>
   <p>Prioridade ${LEAD_PRIORITY_LABELS[priority]} (${a.prioritySource==="manual"?"ajuste manual seu":"automática pelas regras"}): ${esc((a.priorityReasons||[]).join("; ")||"sem sinais de oportunidade no cadastro")}.</p></details>
   ${lead.aiSummary?`<details open><summary>✨ Resumo da IA (só dos dados cadastrados)</summary><p>${esc(lead.aiSummary.summary)}</p>${lead.aiSummary.nextStep?`<p><b>Próximo passo sugerido:</b> ${esc(lead.aiSummary.nextStep)}</p>`:""}<small>Confira antes de usar; a IA não confirma fatos fora do cadastro.</small></details>`:""}
   </div>
   <label>Status no pipeline<select data-lead-status="${esc(lead.id)}">${Object.entries(LEAD_STATUS_LABELS).map(([id,label])=>`<option value="${id}" ${lead.status===id?"selected":""}>${label}</option>`).join("")}</select></label>
   <details><summary>🗂️ Histórico de contatos (${history.length}) e registrar contato</summary>
    ${history.length?`<ul>${history.map(h=>`<li><b>${esc(new Date(h.at).toLocaleString("pt-BR"))}</b> · ${esc(h.kind==="status"?"Status":(LEAD_CHANNEL_LABELS[h.channel]||h.channel||"Contato"))} — ${esc(h.note||"")}${h.nextStep?`<br>Próximo passo: ${esc(h.nextStep)}${h.nextDate?` em ${esc(h.nextDate.split("-").reverse().join("/"))}`:""}`:""}</li>`).join("")}</ul>`:'<p class="hint">Nenhum contato registrado. Registrar é manual: o Radar não envia nada.</p>'}
    <div class="admin-grid">
     <label>Canal<select id="leadContactChannel-${esc(lead.id)}">${Object.entries(LEAD_CHANNEL_LABELS).map(([id,label])=>`<option value="${id}">${label}</option>`).join("")}</select></label>
     <label>Data do próximo passo<input type="date" id="leadContactNextDate-${esc(lead.id)}"></label>
    </div>
    <label>Nota do contato<input id="leadContactNote-${esc(lead.id)}" maxlength="1000" placeholder="Ex.: falei com a dona, pediu proposta"></label>
    <label>Próximo passo<input id="leadContactNextStep-${esc(lead.id)}" maxlength="300" placeholder="Ex.: enviar proposta do cardápio"></label>
    <div class="actions"><button type="button" class="secondary" data-lead-contact="${esc(lead.id)}">➕ Registrar contato manual</button></div>
    <p class="hint">Registrar contato move “Novo” para “Contatado”. Nenhuma mensagem é enviada pelo Radar.</p>
   </details>
   <div class="prospect-actions">
    <button type="button" data-lead-edit="${esc(lead.id)}">✏️ Editar</button>
    <button type="button" class="primary" data-lead-site="${esc(lead.id)}">${lead.siteId?"🌐 Abrir site vinculado":"🌐 Criar site pré-preenchido"}</button>
    <button type="button" data-lead-ai="${esc(lead.id)}">✨ Resumir com IA</button>
    <button type="button" class="danger" data-lead-delete="${esc(lead.id)}">🗑️ Apagar</button>
   </div>
  </article>`;
 }).join("");
}
function leadFormValues(){
 const value=id=>$(id)?.value.trim()||"";
 return {
  name:value("leadName"),segment:value("leadSegment"),phone:value("leadPhone"),whatsapp:value("leadWhatsapp"),
  email:value("leadEmail"),instagram:value("leadInstagram"),website:value("leadWebsite"),menuUrl:value("leadMenuUrl"),
  onlineMenu:$("leadOnlineMenu")?.value||"",onlinePayment:$("leadOnlinePayment")?.value||"",
  instagramOrderLink:$("leadInstagramOrderLink")?.value||"",rating:value("leadRating"),reviewsCount:value("leadReviewsCount"),
  neighborhood:value("leadNeighborhood"),city:value("leadCity"),address:value("leadAddress"),
  status:$("leadStatus")?.value||"novo",priorityManual:$("leadPriorityManual")?.value||"",
  noWebsite:$("leadNoWebsite")?.checked===true,noInstagram:$("leadNoInstagram")?.checked===true,
  noWhatsapp:$("leadNoWhatsapp")?.checked===true,notes:value("leadNotes"),
 };
}
function openLeadDialog(lead=null){
 editingLeadId=lead?.id||null;
 $("leadDialogTitle").textContent=lead?`🎯 Editar lead — ${lead.name}`:"🎯 Cadastrar empresa";
 const set=(id,value)=>{const el=$(id);if(el)el.value=value??""};
 set("leadName",lead?.name);set("leadSegment",lead?.segment);set("leadPhone",lead?.phone);set("leadWhatsapp",lead?.whatsapp);
 set("leadEmail",lead?.email);set("leadInstagram",lead?.instagram);set("leadWebsite",lead?.website);set("leadMenuUrl",lead?.menuUrl);
 set("leadOnlineMenu",lead?.onlineMenu||"");set("leadOnlinePayment",lead?.onlinePayment||"");
 set("leadInstagramOrderLink",lead?.instagramOrderLink||"");
 set("leadRating",lead?.rating!==null&&lead?.rating!==undefined?String(lead.rating).replace(".",","):"");
 set("leadReviewsCount",lead?.reviewsCount??"");set("leadNeighborhood",lead?.neighborhood);set("leadCity",lead?.city);
 set("leadAddress",lead?.address);set("leadStatus",lead?.status||"novo");set("leadPriorityManual",lead?.priorityManual||"");
 set("leadNotes",lead?.notes);
 $("leadNoWebsite").checked=lead?.noWebsite===true;
 $("leadNoInstagram").checked=lead?.noInstagram===true;
 $("leadNoWhatsapp").checked=lead?.noWhatsapp===true;
 $("leadFormStatus").textContent="";
 $("leadDialog").showModal();
}
async function saveLeadForm(force=false){
 const status=$("leadFormStatus"),button=$("leadSave");
 button.disabled=true;status.textContent="Salvando lead…";
 try{
  const body={...leadFormValues(),force};
  const r=await fetch(editingLeadId?`/api/admin/leads/${encodeURIComponent(editingLeadId)}`:"/api/admin/leads",{
   method:editingLeadId?"PATCH":"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const d=await r.json().catch(()=>({}));
  if(r.status===409&&d.duplicate){
   if(confirm(`${d.error}\n\nCriar/salvar mesmo assim como lead separado?`)){button.disabled=false;return saveLeadForm(true)}
   status.textContent=d.error;return;
  }
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível salvar o lead.");
  $("leadDialog").close();
  await loadLeads();
  setStatus(`Lead "${d.lead.name}" salvo. Prioridade ${LEAD_PRIORITY_LABELS[d.lead.analysis.effectivePriority]} e presença ${d.lead.analysis.presenceScore}/100, calculadas do cadastro.`);
 }catch(e){status.textContent=e.message||"Não foi possível salvar o lead."}
 finally{button.disabled=false}
}
async function importLeadsFromPanel(){
 const status=$("leadImportStatus"),result=$("leadImportResult"),button=$("leadImportRun");
 const text=$("leadImportText").value;
 if(!text.trim()){status.textContent="Cole a lista ou escolha um arquivo CSV/TXT primeiro.";return}
 button.disabled=true;status.textContent="Importando…";result.innerHTML="";
 try{
  const r=await fetch("/api/admin/leads/import",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível importar a lista.");
  const res=d.result;
  status.textContent=`Importação concluída: ${res.created} novo(s), ${res.duplicates} duplicado(s), ${res.errors} linha(s) com erro, de ${res.totalRows} linha(s).`;
  result.innerHTML=`${res.duplicateRows?.length?`<div class="analysis"><b>Duplicados ignorados</b><ul>${res.duplicateRows.map(x=>`<li>Linha ${x.line}: ${esc(x.name)} já estava cadastrado como ${esc(x.existingName)}.</li>`).join("")}</ul></div>`:""}${res.errorRows?.length?`<div class="analysis"><b>Linhas com erro (não importadas)</b><ul>${res.errorRows.map(x=>`<li>Linha ${x.line}: ${esc(x.error)}</li>`).join("")}</ul></div>`:""}`;
  await loadLeads();
 }catch(e){status.textContent=e.message||"Não foi possível importar a lista."}
 finally{button.disabled=false}
}
async function createSiteFromLead(id){
 const lead=leads.find(x=>String(x.id)===String(id));
 try{
  const r=await fetch(`/api/admin/leads/${encodeURIComponent(id)}/create-site`,{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível criar o site do lead.");
  const platform=norm(d.platform);
  const index=platforms.findIndex(p=>String(p.id)===String(platform.id));
  if(index<0)platforms.push(platform);else platforms[index]=norm({...platforms[index],...d.platform});
  save({sync:false});
  await loadLeads();
  setStatus(d.alreadyLinked?`Site já vinculado a "${lead?.name||platform.name}" aberto no editor. Nada foi publicado.`:`Site de "${platform.name}" criado como rascunho pré-preenchido e vinculado ao lead. Nada foi publicado: revise e publique quando quiser.`);
  openEditor(platforms.find(p=>String(p.id)===String(platform.id))||platform,"adm");
 }catch(e){alert(e.message||"Não foi possível criar o site do lead.")}
}
async function saveLeadFromResult(business){
 if(!business)return;
 try{
  const r=await fetch("/api/admin/leads",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
   name:business.name,segment:labels[business.type]||"",type:business.type,phone:business.phone||"",
   whatsapp:business.whatsapp||"",instagram:business.instagram||"",website:business.website||"",
   address:business.address||"",source:"busca-radar"})});
  const d=await r.json().catch(()=>({}));
  if(r.status===409&&d.duplicate){alert(`"${business.name}" já está nos leads. Veja no painel Radar comercial.`);$("leadsPanel")?.scrollIntoView({behavior:"smooth",block:"start"});await loadLeads();return}
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível salvar o lead.");
  await loadLeads();
  setStatus(`"${business.name}" salvo nos leads. Confira e complete os dados no painel Radar comercial; nenhum contato foi feito.`);
  $("leadsPanel")?.scrollIntoView({behavior:"smooth",block:"start"});
 }catch(e){alert(e.message||"Não foi possível salvar o lead.")}
}
function bindLeadsPanel(){
 const panel=$("leadsPanel");if(!panel)return;
 $("leadNew")?.addEventListener("click",()=>openLeadDialog());
 $("leadsRefresh")?.addEventListener("click",loadLeads);
 $("leadImportOpen")?.addEventListener("click",()=>{$("leadImportStatus").textContent="";$("leadImportResult").innerHTML="";$("leadImportDialog").showModal()});
 $("leadDialogClose")?.addEventListener("click",()=>$("leadDialog").close());
 $("leadCancel")?.addEventListener("click",()=>$("leadDialog").close());
 $("leadSave")?.addEventListener("click",()=>saveLeadForm());
 $("leadImportClose")?.addEventListener("click",()=>$("leadImportDialog").close());
 $("leadImportCancel")?.addEventListener("click",()=>$("leadImportDialog").close());
 $("leadImportRun")?.addEventListener("click",importLeadsFromPanel);
 $("leadImportFile")?.addEventListener("change",async e=>{
  const file=e.target.files?.[0];if(!file)return;
  $("leadImportText").value=await file.text();
  $("leadImportStatus").textContent=`Arquivo "${file.name}" carregado. Confira a lista e toque em Importar.`;
 });
 for(const id of ["leadStatusFilter","leadPriorityFilter","leadSort"])$(id)?.addEventListener("change",loadLeads);
 for(const id of ["leadSearch","leadSegmentFilter","leadNeighborhoodFilter"])$(id)?.addEventListener("input",()=>{
  clearTimeout(leadSearchTimer);leadSearchTimer=setTimeout(loadLeads,350);
 });
 panel.addEventListener("change",async e=>{
  const select=e.target.closest("[data-lead-status]");if(!select)return;
  const id=select.dataset.leadStatus;
  try{
   const r=await fetch(`/api/admin/leads/${encodeURIComponent(id)}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({status:select.value})});
   const d=await r.json().catch(()=>({}));
   if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível mudar o status.");
   await loadLeads();
   setStatus(`Status de "${d.lead.name}": ${LEAD_STATUS_LABELS[d.lead.status]} (registrado no histórico).`);
  }catch(err){alert(err.message);loadLeads()}
 });
 panel.addEventListener("click",async e=>{
  const edit=e.target.closest("[data-lead-edit]"),site=e.target.closest("[data-lead-site]"),
   ai=e.target.closest("[data-lead-ai]"),del=e.target.closest("[data-lead-delete]"),
   contact=e.target.closest("[data-lead-contact]");
  if(edit){const lead=leads.find(x=>String(x.id)===String(edit.dataset.leadEdit));if(lead)openLeadDialog(lead);return}
  if(site){createSiteFromLead(site.dataset.leadSite);return}
  if(contact){
   const id=contact.dataset.leadContact;
   const body={channel:$(`leadContactChannel-${id}`)?.value,note:$(`leadContactNote-${id}`)?.value,
    nextStep:$(`leadContactNextStep-${id}`)?.value,nextDate:$(`leadContactNextDate-${id}`)?.value};
   contact.disabled=true;
   try{
    const r=await fetch(`/api/admin/leads/${encodeURIComponent(id)}/contacts`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const d=await r.json().catch(()=>({}));
    if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível registrar o contato.");
    await loadLeads();
    setStatus(`Contato manual registrado para "${d.lead.name}". Nenhuma mensagem foi enviada pelo Radar.`);
   }catch(err){alert(err.message);contact.disabled=false}
   return;
  }
  if(ai){
   const id=ai.dataset.leadAi;ai.disabled=true;ai.textContent="⏳ Resumindo…";
   try{
    const r=await fetch(`/api/admin/leads/${encodeURIComponent(id)}/ai-summary`,{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
    const d=await r.json().catch(()=>({}));
    if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível resumir com IA.");
    await loadLeads();
    setStatus("Resumo da IA salvo no lead, só a partir dos dados cadastrados. Confira antes de usar.");
   }catch(err){alert(err.message);ai.disabled=false;ai.textContent="✨ Resumir com IA"}
   return;
  }
  if(del){
   const lead=leads.find(x=>String(x.id)===String(del.dataset.leadDelete));
   if(!confirm(`Apagar o lead "${lead?.name||""}" e seu histórico? O site vinculado, se existir, não é apagado.`))return;
   try{
    const r=await fetch(`/api/admin/leads/${encodeURIComponent(del.dataset.leadDelete)}`,{method:"DELETE"});
    const d=await r.json().catch(()=>({}));
    if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível apagar o lead.");
    await loadLeads();setStatus("Lead apagado.");
   }catch(err){alert(err.message)}
  }
 });
}
bindLeadsPanel();
/* ---------- V21.18.0: publicação, domínios e painel de vários sites ---------- */
function fmtDateTime(value){if(!value)return "—";const d=new Date(value);return Number.isNaN(d.getTime())?"—":d.toLocaleString("pt-BR",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"})}
function domainStatusLabel(status){return {pendente:"🟡 Pendente (aguardando DNS)",propagando:"🟠 Propagando (DNS certo, HTTPS pendente)",ativo:"🟢 Ativo (DNS + HTTPS)",erro:"🔴 Erro (corrigir DNS/hospedagem)"}[status]||"—"}
function publishStatusLabel(status){return {publicado:"🟢 Publicado",desatualizado:"🟠 Publicado, com alterações não republicadas",rascunho:"⚪ Rascunho (não publicado)"}[status]||status}
function dnsInstructionsHtml(instructions){
 if(!instructions)return "";
 const rows=(instructions.records||[]).map(r=>`<li><b>${esc(r.type)}</b> · Nome: <b>${esc(r.name)}</b> · Valor: <b>${esc(r.value)}</b> · TTL: ${esc(r.ttl)}<br><span class="hint">${esc(r.purpose||"")}</span></li>`).join("");
 const notes=(instructions.notes||[]).map(n=>`<li>${esc(n)}</li>`).join("");
 return `<h4>Registros DNS para criar no provedor do domínio</h4><ul>${rows||"<li>Nenhum registro gerado.</li>"}</ul><ul>${notes}</ul>`;
}
function autoDomainStatusLabel(status){return {registrando:"⏳ Registrando…",registrado:"✅ Registrado (DNS pendente)",propagando:"🟠 Propagando (aguardando DNS/HTTPS)",ativo:"🟢 Ativo",erro:"🔴 Erro (veja o motivo e retome)"}[status]||status||"—"}
function automationHtml(data){
 const a=data?.automation;const reg=data?.registrar;
 let html=reg?`<p class="hint"><b>Registrador:</b> ${esc(reg.detail)}</p>`:"";
 if(!a)return html;
 html+=`<p><b>🤖 Domínio automático:</b> ${esc(a.domain)} · ${esc(autoDomainStatusLabel(a.status))}${a.provider?` · via ${esc(a.provider)}`:""}${a.price!=null?` · ${esc(a.currency)} ${esc(String(a.price).replace(".",","))}`:""}${a.expiresAt?` · vence em ${esc(fmtDateTime(a.expiresAt))}`:""} · renovação automática ${a.autoRenew?"<b>ligada</b>":"desligada"}</p>`;
 if(a.expiryAlert)html+=`<p>⚠️ ${esc(a.expiryAlert.detail)}</p>`;
 if(a.lastError)html+=`<p>🔴 Último erro: ${esc(a.lastError)}</p>`;
 html+=`<div class="actions"><button type="button" data-act="resume-domain">↻ Retomar (só etapas seguras, sem cobrar de novo)</button><button type="button" data-act="toggle-auto-renew">${a.autoRenew?"Desligar renovação automática":"Ligar renovação automática"}</button></div>`;
 if(a.history?.length)html+=`<ul>${a.history.slice(-6).map(h=>`<li>${esc(fmtDateTime(h.at))} · ${esc(h.detail)}</li>`).join("")}</ul>`;
 return html;
}
function domainPanelHtml(data){
 if(!data?.domain)return `<p><b>Nenhum domínio personalizado cadastrado.</b> Informe o domínio acima e toque em “Cadastrar domínio” para receber os registros DNS exatos, ou use o domínio automático abaixo.</p>`+automationHtml(data);
 return `<p><b>Domínio:</b> ${esc(data.domain)} · <b>Status:</b> ${esc(domainStatusLabel(data.domainStatus))}${data.domainCheckedAt?` · verificado em ${esc(fmtDateTime(data.domainCheckedAt))}`:""}</p>${data.domainDetail?`<p>${esc(data.domainDetail)}</p>`:""}${automationHtml(data)}${dnsInstructionsHtml(data.instructions)}`;
}
async function searchAutoDomain(){
 const q=String($("autoDomainQuery")?.value||"").trim();const box=$("autoDomainResults");
 if(!q){alert("Informe o nome para buscar (ex.: cantinadobairro).");return}
 if(box)box.innerHTML='<p class="hint">Buscando disponibilidade e preço no registrador…</p>';
 try{
  const r=await fetch(`/api/admin/domains/search?q=${encodeURIComponent(q)}`,{cache:"no-store"});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"A busca falhou.");
  if(box)box.innerHTML=(d.candidates?.length?d.candidates.map(c=>`<p><b>${esc(c.domain)}</b> · ${c.available?"✅ disponível":"❌ ocupado"}${c.price!=null?` · ${esc(c.currency)} ${esc(String(c.price).replace(".",","))}`:""}${c.premium?" · premium":""} ${c.available&&c.withinCap?`<button type="button" data-provision-domain="${esc(c.domain)}">🤖 Registrar e conectar</button>`:c.available?' <span class="hint">(acima do teto/premium: fora da automação)</span>':""}</p>`).join(""):'<p>Nenhum candidato retornado. Tente outro nome.</p>');
 }catch(e){if(box)box.innerHTML=`<p>🔴 ${esc(e.message||e)}</p>`}
}
async function provisionAutoDomain(domain){
 const p=persistEd();if(!p||!domain)return;
 if(!confirm(`Registrar ${domain} agora e conectar neste site?\n\nIsso gasta dinheiro de verdade na conta do registrador e NÃO tem reembolso. É o mesmo disparo que o pagamento confirmado fará sozinho.`))return;
 setStatus(`Registrando ${domain} e apontando o DNS…`);
 try{
  const r=await fetch(`/api/admin/sites/${encodeURIComponent(String(p.id))}/domain/provision`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({domain,confirm:"REGISTRAR",trigger:"manual_owner"})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"O provisionamento falhou.");
  ed.domain=d.domain||domain;p.domain=ed.domain;save();
  const el=$("domainPanel");if(el)el.innerHTML=`<p>${esc(d.message||"")}</p>`+domainPanelHtml(d);
  setStatus(d.message||"Domínio provisionado.");loadPublishingPanel();
 }catch(e){setStatus(e.message||"Falha no domínio automático.",true);alert(e.message||"Falha no domínio automático.");loadDomainPanel()}
}
document.addEventListener("click",e=>{
 const provision=e.target.closest?.("[data-provision-domain]");
 if(provision){provisionAutoDomain(provision.dataset.provisionDomain);return}
 const act=e.target.closest?.("[data-act]")?.dataset.act;
 if(act==="resume-domain"){const domain=String(ed?.domain||"").trim();if(domain)provisionAutoDomain(domain.replace(/^www\./,""));else alert("Nenhum domínio automático para retomar neste site.")}
 if(act==="toggle-auto-renew")toggleAutoRenew();
});
async function toggleAutoRenew(){
 const p=persistEd();if(!p)return;
 try{
  const current=await (await fetch(`/api/admin/sites/${encodeURIComponent(String(p.id))}/domain`,{cache:"no-store"})).json();
  const enabled=!(current?.automation?.autoRenew===true);
  if(enabled&&!confirm("Ligar a renovação automática? O registrador cobrará sozinho perto do vencimento."))return;
  const r=await fetch(`/api/admin/sites/${encodeURIComponent(String(p.id))}/domain/auto-renew`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({autoRenew:enabled})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível alterar a renovação automática.");
  const el=$("domainPanel");if(el)el.innerHTML=domainPanelHtml(d);
  setStatus(`Renovação automática ${enabled?"ligada":"desligada"}.`);
 }catch(e){alert(e.message||"Falha na renovação automática.")}
}
async function loadDomainExpiryAlerts(){
 const el=$("centralDomainAlert");if(!el)return;
 try{
  const r=await fetch("/api/admin/domains/registrar/status",{cache:"no-store"});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok||!d.expiryAlerts?.length){el.hidden=true;return}
  el.hidden=false;
  el.textContent="⚠️ Domínio(s) vencendo: "+d.expiryAlerts.map(a=>`${a.domain} — ${a.detail}`).join(" · ");
 }catch{el.hidden=true}
}
async function loadDomainPanel(){
 const el=$("domainPanel");if(!el||!ed?.id)return;
 try{
  const r=await fetch(`/api/admin/sites/${encodeURIComponent(String(ed.id))}/domain`,{cache:"no-store"});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível consultar o domínio.");
  if(d.domain&&ed.domain!==d.domain){ed.domain=d.domain;const input=document.querySelector('[data-p="domain"]');if(input)input.value=d.domain}
  ed.autoRepublish=d.autoRepublish===true;
  const toggle=$("autoRepublishToggle");if(toggle)toggle.checked=ed.autoRepublish;
  el.innerHTML=domainPanelHtml(d);
 }catch(e){el.innerHTML=`<p>Não foi possível consultar o domínio agora: ${esc(e.message||e)}</p>`}
}
async function saveSiteDomainFromEditor(remove=false){
 const p=persistEd();if(!p)return;
 const domain=remove?"":String(ed.domain||"").trim();
 if(!remove&&!domain){alert("Informe primeiro o domínio personalizado (ex.: www.seunegocio.com.br).");return}
 setStatus(remove?"Removendo o domínio…":"Cadastrando o domínio no servidor…");
 try{
  const r=await fetch(`/api/admin/sites/${encodeURIComponent(String(p.id))}/domain`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({domain})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"O servidor recusou o domínio.");
  ed.domain=d.domain||"";p.domain=ed.domain;save();
  const el=$("domainPanel");if(el)el.innerHTML=`<p>${esc(d.message||"")}</p>`+domainPanelHtml(d);
  setStatus(d.message||"Domínio salvo.");
  loadPublishingPanel();
 }catch(e){setStatus(e.message||"Falha ao salvar o domínio.",true);alert(e.message||"Falha ao salvar o domínio.")}
}
async function verifySiteDomainFromEditor(){
 const p=persistEd();if(!p)return;
 setStatus("Verificando DNS e HTTPS do domínio…");
 try{
  const r=await fetch(`/api/admin/sites/${encodeURIComponent(String(p.id))}/domain/verify`,{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível verificar o domínio.");
  const el=$("domainPanel");if(el)el.innerHTML=domainPanelHtml(d);
  setStatus(`Domínio ${d.domain}: ${domainStatusLabel(d.domainStatus)}. ${d.domainDetail||""}`);
  loadPublishingPanel();
 }catch(e){setStatus(e.message||"Falha na verificação.",true);alert(e.message||"Falha na verificação do domínio.")}
}
document.addEventListener("change",async e=>{
 if(e.target?.id!=="autoRepublishToggle"||!ed?.id)return;
 const enabled=e.target.checked===true;
 try{
  const r=await fetch(`/api/admin/sites/${encodeURIComponent(String(ed.id))}/publish-settings`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({autoRepublish:enabled})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível salvar a configuração.");
  ed.autoRepublish=enabled;
  const platform=platforms.find(x=>String(x.id)===String(ed.id));if(platform)platform.autoRepublish=enabled;
  setStatus(enabled?"Republicação automática ligada: ao salvar, o site publicado é atualizado sozinho.":"Republicação automática desligada: publicar volta a ser manual.");
  loadPublishingPanel();
 }catch(err){e.target.checked=!enabled;alert(err.message||"Falha ao salvar a configuração de publicação.")}
});
/* Republicação automática ao salvar: só para site já publicado e com o
   liga/desliga ligado; com espera para juntar edições seguidas. */
let autoRepublishTimer=null,autoRepublishRunning=false;
function scheduleAutoRepublish(p){
 if(!p?.id||!p.published||p.autoRepublish!==true)return;
 clearTimeout(autoRepublishTimer);
 autoRepublishTimer=setTimeout(async()=>{
  if(autoRepublishRunning)return;
  autoRepublishRunning=true;
  try{
   const current=platforms.find(x=>String(x.id)===String(p.id))||p;
   if(!current.published||current.autoRepublish!==true)return;
   setAutosaveStatus("Republicando automaticamente…");
   const ok=await publishPublicRegistry(current,"auto");
   setAutosaveStatus(ok?"✓ Salvo e republicado automaticamente às "+new Date().toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit",second:"2-digit"}):"Salvo, mas a republicação automática não foi confirmada pelo servidor.");
   if(ok)loadPublishingPanel();
  }finally{autoRepublishRunning=false}
 },4000);
}
let publishingPanelData=null;
async function loadPublishingPanel(){
 const el=$("publishingSites");if(!el||window.__RADAR_CUSTOM_SITE_ID__)return;
 try{
  const r=await fetch("/api/admin/sites",{cache:"no-store"});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível listar os sites.");
  publishingPanelData=d;
  for(const site of d.sites||[]){const platform=platforms.find(x=>String(x.id)===String(site.id));if(platform){platform.autoRepublish=site.autoRepublish===true;if(site.customDomain)platform.domain=site.customDomain}}
  renderPublishingPanel();
 }catch(e){el.innerHTML=`<p class="hint">Não foi possível carregar a lista agora: ${esc(e.message||e)} Toque em “Atualizar lista” para tentar de novo.</p>`}
}
function renderPublishingPanel(){
 const el=$("publishingSites");if(!el||!publishingPanelData)return;
 const sites=publishingPanelData.sites||[];
 if(!sites.length){el.innerHTML='<div class="empty">Nenhum site salvo ainda. Crie um projeto para ele aparecer aqui.</div>';return}
 el.innerHTML=`<p class="hint">Gerador ${esc(publishingPanelData.generatorVersion||"")} · Host do Radar: ${esc(publishingPanelData.radarHost||"não configurado")} · Cloudflare Pages: ${publishingPanelData.cloudflareConfigured?"configurada ("+esc(publishingPanelData.cloudflarePagesProject||"")+")":"não configurada (publicação vale no Radar)"}</p>`+sites.map(site=>`<article class="platform"><div><h3>${esc(site.name)}</h3><span class="chip">${esc(labels[site.type]||site.type||"Site")}</span> <span class="chip">${esc(publishStatusLabel(site.status))}</span>${site.customDomain?` <span class="chip">🌍 ${esc(site.customDomain)} · ${esc(domainStatusLabel(site.domainStatus))}</span>`:' <span class="chip">Sem domínio personalizado</span>'}</div><p>Última publicação: <b>${esc(fmtDateTime(site.lastPublishedAt))}</b>${site.generatorVersion?` · gerador ${esc(site.generatorVersion)}`:""}${site.publishCount?` · ${site.publishCount} publicação(ões) registrada(s)`:""}<br>Endereço: <a href="${esc(site.url)}" target="_blank" rel="noopener">${esc(location.origin+site.url)}</a>${site.domainUrl?`<br>Domínio: <a href="${esc(site.domainUrl)}" target="_blank" rel="noopener">${esc(site.domainUrl)}</a>`:""}${site.cloudflareUrl?`<br>Cloudflare: <a href="${esc(site.cloudflareUrl)}" target="_blank" rel="noopener">${esc(site.cloudflareUrl)}</a>`:""}</p><label><input type="checkbox" data-pub-auto="${esc(site.id)}" ${site.autoRepublish?"checked":""}> Republicar automaticamente ao salvar</label><div class="links plat-actions"><a href="${esc(site.domainUrl||site.url)}" target="_blank" rel="noopener"><button type="button">↗ Abrir site</button></a><button type="button" data-pub-republish="${esc(site.id)}" class="primary">🚀 Republicar</button>${site.customDomain?`<button type="button" data-pub-verify="${esc(site.id)}">🔎 Verificar domínio</button>`:""}<button type="button" data-pub-domain="${esc(site.id)}">🌍 Domínio/DNS</button></div></article>`).join("");
}
async function batchRepublishAll(){
 const sites=(publishingPanelData?.sites||[]).filter(site=>site.published);
 if(!sites.length){alert("Nenhum site publicado para republicar em lote. Publique um site primeiro.");return}
 if(!confirm(`Republicar ${sites.length} site(s) publicado(s) agora? O HTML de cada um é regenerado com o gerador atual e a publicação fica registrada.`))return;
 setStatus(`Republicando ${sites.length} site(s) em lote…`);
 const ids=[];
 for(const site of sites){
  const platform=platforms.find(x=>String(x.id)===String(site.id));
  if(!platform)continue;
  const ok=await publishPublicRegistry(platform,"preview");
  if(ok)ids.push(String(site.id));
 }
 if(!ids.length){setStatus("Nenhum site pôde ser regenerado para o lote.",true);alert("Nenhum site pôde ser regenerado para o lote. Confira a conexão e tente de novo.");return}
 try{
  const r=await fetch("/api/admin/publish/batch",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ids,cloudflare:true})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"O servidor não confirmou o lote.");
  const okCount=(d.results||[]).filter(x=>x.ok).length;
  const cf=d.cloudflare?.ok?" Deploy Cloudflare concluído.":(d.cloudflare?.error?" "+d.cloudflare.error:"");
  setStatus(`Lote concluído: ${okCount}/${ids.length} site(s) republicado(s) e registrado(s).${cf}`);
  alert(`Republicação em lote concluída: ${okCount}/${ids.length} site(s).${cf}`);
 }catch(e){setStatus(e.message||"Falha no lote.",true);alert(e.message||"Falha na republicação em lote.")}
 loadPublishingPanel();
}
$("publishingRefresh")?.addEventListener("click",loadPublishingPanel);
$("publishingBatch")?.addEventListener("click",batchRepublishAll);
$("publishingPanel")?.addEventListener("click",async e=>{
 const republish=e.target.closest("[data-pub-republish]"),verify=e.target.closest("[data-pub-verify]"),domain=e.target.closest("[data-pub-domain]");
 if(republish){const ok=await publish(republish.dataset.pubRepublish);if(ok)loadPublishingPanel();return}
 if(verify){
  verify.disabled=true;verify.textContent="⏳ Verificando…";
  try{
   const r=await fetch(`/api/admin/sites/${encodeURIComponent(verify.dataset.pubVerify)}/domain/verify`,{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
   const d=await r.json().catch(()=>({}));
   if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível verificar.");
   alert(`Domínio ${d.domain}: ${domainStatusLabel(d.domainStatus)}\n\n${d.domainDetail||""}`);
  }catch(err){alert(err.message||"Falha na verificação do domínio.")}
  loadPublishingPanel();return;
 }
 if(domain){const p=platforms.find(x=>String(x.id)===String(domain.dataset.pubDomain));if(p){openEditor(p,"adm");tab="final";renderTab()}else alert("Abra o projeto em “Projetos de sites salvos” para configurar o domínio.")}
});
$("publishingPanel")?.addEventListener("change",async e=>{
 const toggle=e.target.closest("[data-pub-auto]");if(!toggle)return;
 const enabled=toggle.checked===true;
 try{
  const r=await fetch(`/api/admin/sites/${encodeURIComponent(toggle.dataset.pubAuto)}/publish-settings`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({autoRepublish:enabled})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível salvar.");
  const platform=platforms.find(x=>String(x.id)===String(toggle.dataset.pubAuto));if(platform)platform.autoRepublish=enabled;
  setStatus(enabled?"Republicação automática ligada para este site.":"Republicação automática desligada para este site.");
 }catch(err){toggle.checked=!enabled;alert(err.message||"Falha ao salvar a configuração.")}
});
/* ---------- Minhas plataformas / prévia / publicação ---------- */
function renderPlatforms(){$("platforms").innerHTML=platforms.length?platforms.map(p=>`<article class="platform"><div><h3>${esc(p.name)}</h3><span class="chip">${esc(labels[p.type])}</span> <span class="chip">${esc(LEVELS[p.level||"professional"].name)}</span> <span class="chip">${p.published?"Publicada":"Rascunho"}</span></div><p>${esc(p.description||"")}</p><div class="links plat-actions"><button data-adm="${p.id}" class="primary">⚙️ Abrir ADM</button><button data-edit="${p.id}">✏️ Editar dados</button><button type="button" data-preview="${p.id}" class="public-preview-cta" aria-label="Abrir prévia pública de ${esc(p.name)}">👁️ Prévia pública</button><button data-review-project="${p.id}">🔎 Revisar site</button><button data-domain-project="${p.id}">🌍 Domínio/hospedagem</button><button data-send-demo="${p.id}">📨 Enviar demonstração</button><button data-publish="${p.id}" class="primary">${p.published?"🔗 Copiar link":"🚀 Publicar"}</button>${p.published?`<button data-admlink="${p.id}">🔑 Link do ADM</button><button data-dl="${p.id}">⬇️ Baixar HTML</button>`:""}<button data-del="${p.id}" class="danger">🗑️ Apagar</button></div></article>`).join(""):'<div class="empty">Nenhum projeto salvo ainda. Use “Criar projeto” em um resultado para começar.</div>'}
function enc(p){return encodeURIComponent(btoa(unescape(encodeURIComponent(JSON.stringify(p)))))}
function dec(x){
  const input=String(x??"");
  const attempts=[input,decodeURIComponentSafe(input)];
  for(const candidate of attempts){
    try{
      let raw=String(candidate||"").replace(/\s/g,"+").replace(/-/g,"+").replace(/_/g,"/");
      raw=raw.replace(/[^A-Za-z0-9+/=]/g,"");
      while(raw.length%4)raw+="=";
      const bin=atob(raw);
      const bytes=Uint8Array.from(bin,c=>c.charCodeAt(0));
      return JSON.parse(new TextDecoder("utf-8").decode(bytes));
    }catch(e){}
  }
  return null;
}
function decodeURIComponentSafe(x){try{return decodeURIComponent(x)}catch{return x}}
function b64url(bytes){let s="";for(const b of bytes)s+=String.fromCharCode(b);return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"")}
function fromB64url(s){let raw=String(s||"").replace(/-/g,"+").replace(/_/g,"/");while(raw.length%4)raw+="=";const bin=atob(raw);return Uint8Array.from(bin,c=>c.charCodeAt(0))}
async function compressText(text){
  if(!window.CompressionStream)return null;
  const cs=new CompressionStream("gzip");
  const writer=cs.writable.getWriter();writer.write(new TextEncoder().encode(text));writer.close();
  const buf=await new Response(cs.readable).arrayBuffer();
  return b64url(new Uint8Array(buf));
}
async function decompressText(token){
  try{
    if(!window.DecompressionStream)return null;
    const ds=new DecompressionStream("gzip");
    const writer=ds.writable.getWriter();writer.write(fromB64url(token));writer.close();
    const buf=await new Response(ds.readable).arrayBuffer();
    return new TextDecoder().decode(buf);
  }catch{return null}
}
function makeCompactSiteLink(p,_demoId){
  // V16.0.0: o link enviado é o mesmo link canônico do site, não um ID de venda.
  return publicSiteLinkFor(p);
}
function shareLink(p,param){let n=0;const q=JSON.parse(JSON.stringify(p)),cut=s=>(s&&s.startsWith("data:"))?(n++,""):s;q.banner=cut(q.banner);q.gallery=(q.gallery||[]).map(cut).filter(Boolean);q.items=(q.items||[]).map(i=>({...i,img:cut(i.img)}));q.designImages=(q.designImages||[]).map(cut).filter(Boolean);(q.designProposals||[]).forEach(d=>d.images=(d.images||[]).map(cut));["staff","services","rooms","specialties"].forEach(k=>{if(Array.isArray(q[k]))q[k]=q[k].map(x=>({...x,img:cut(x.img)}))});return{url:location.origin+location.pathname+"?"+param+"="+enc(q),stripped:n}}
async function sendDemo(id){
  const p=platforms.find(x=>String(x.id)===String(id));
  if(!p){alert("Salve a demonstração antes de enviar.");return}
  let sale=sales.find(s=>String(s.platformId||s.businessId)===String(p.id)||s.name===p.name);
  if(!sale){sale={id:crypto.randomUUID(),name:p.name,type:p.type,phone:p.phone,whatsapp:p.whatsapp,stage:"demo",createdAt:new Date().toISOString(),service:"Site profissional",price:0,paymentStatus:"pending"};sales.push(sale)}
  sale.platformId=p.id;sale.businessId=p.id;sale.name=p.name;sale.type=p.type;sale.phone=sale.phone||p.phone;sale.whatsapp=sale.whatsapp||p.whatsapp;sale.stage="preview";sale.demoSentAt=new Date().toISOString();sale.demoViewedAt=null;sale.approvedAt=null;sale.updatedAt=new Date().toISOString();
  let url=publicSiteLinkFor(p);
  sale.publishedUrl=url;
  // Aguarda gravações anteriores para impedir que uma sincronização antiga sobrescreva
  // a demonstração recém-registrada no banco.
  await serverPersistQueue;
  let response,data;
  try{
    const snapshot=norm(JSON.parse(JSON.stringify(p)));
    response=await fetch("/api/demo/register",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({platform:snapshot,sale,html:fullDoc(snapshot)})});
    data=await response.json().catch(()=>({}));
  }catch(error){
    alert(`Não foi possível conectar ao servidor para salvar a demonstração. O link não foi enviado.\n\nDetalhe: ${String(error.message||error)}`);
    return;
  }
  if(!response.ok||!data?.ok){
    alert(`O servidor não confirmou o salvamento da demonstração. O link não foi enviado.\n\nDetalhe: ${data?.error||`HTTP ${response.status}`}${data?.storage?.detail?`\nArmazenamento: ${data.storage.detail}`:""}`);
    return;
  }
  try{
    const check=await fetch(`/api/site/${encodeURIComponent(String(p.id))}`,{cache:"no-store"});
    const publicData=await check.json().catch(()=>({}));
    if(!check.ok||!publicData?.platform||String(publicData.platform.id)!==String(p.id))throw new Error(publicData?.error||`HTTP ${check.status}`);
  }catch(error){
    alert(`A demonstração foi gravada, mas o Radar não conseguiu validar o link público. O link não foi enviado.\n\nDetalhe: ${String(error.message||error)}`);
    return;
  }
  localStorage.setItem(SALES_KEY,JSON.stringify(sales));
  serverSyncReady=true;renderSalesPipeline();
  let number=phoneDigits(sale.whatsapp||sale.phone||"");if(number.length===10||number.length===11)number="55"+number;
  const message=`Olá! Preparei uma demonstração personalizada para ${p.name}. Você pode visualizar o site neste link: ${url}\n\nQuando puder, veja a proposta e me diga o que achou. O botão de aprovação fica na própria página.`;
  copy(url);
  if(number){
    const waUrl=`https://wa.me/${number}?text=${encodeURIComponent(message)}`;
    const popup=window.open(waUrl,"_blank","noopener");
    if(!popup)alert(`A demonstração foi salva e o link foi copiado. O navegador bloqueou a abertura automática do WhatsApp.\n\nLink: ${url}`);
    else alert("Demonstração salva e link validado. Confira a conversa do WhatsApp e toque em Enviar.");
  }else alert(`Demonstração salva e link validado. O link foi copiado.\n\n${url}\n\nMensagem sugerida:\n${message}`);
}
function copy(t){if(navigator.clipboard)navigator.clipboard.writeText(t).catch(()=>{})}
async function publish(id){
 const p=platforms.find(x=>String(x.id)===String(id));if(!p)return false;
 setStatus("Salvando a versão pública do site...");
 const registered=await publishPublicRegistry(p);
 if(!registered){setStatus("Não foi possível salvar a versão pública.",true);alert("O servidor não confirmou o salvamento do site. Confira a conexão e tente novamente.");return false}
 let url=`${location.origin}/site/${encodeURIComponent(String(p.id))}`;
 try{
   const r=await fetch("/api/publish/cloudflare",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:String(p.id)})});
   const d=await r.json().catch(()=>({}));
   if(r.ok&&d.ok&&d.url){p.cloudflareUrl=d.url;p.cloudflareProject=d.project;p.published=true;save();url=d.url;}
   else if(d.configured!==false){setStatus(d.error||"A publicação na Cloudflare falhou.",true);alert((d.error||"A publicação na Cloudflare falhou.")+"\n\nO projeto foi salvo no Radar, mas não vou marcar o site como publicado na Cloudflare.");return false;}
   else {p.published=true;save();}
 }catch(e){setStatus("Não foi possível confirmar a publicação Cloudflare.",true);alert("O site foi salvo no Radar, mas a publicação externa não foi confirmada. Confira o deploy e tente novamente.");return false}
 const sale=sales.find(s=>String(s.businessId)===String(p.id)||String(s.platformId)===String(p.id)||s.name===p.name);
 if(sale){sale.stage="published";sale.publishedUrl=url;sale.updatedAt=new Date().toISOString();saveSales()}
 copy(url);setStatus("Site salvo e endereço de publicação copiado.");if(typeof loadPublishingPanel==="function")loadPublishingPanel();alert("Publicação confirmada.\n\n"+url);return true
}
function openPreview(id){const p=platforms.find(x=>String(x.id)===String(id));if(!p){setStatus("Não foi possível localizar este projeto para abrir a prévia.",true);return}previewId=String(p.id);dev="mobile";const sale=sales.find(s=>String(s.businessId)===String(p.id)||String(s.platformId)===String(p.id)||s.name===p.name);if(sale&&stageIndex(sale.stage)<stageIndex("preview"))advanceSale(sale.id,"preview");drawPreview();const dialog=$("previewDialog");if(dialog&&!dialog.open)dialog.showModal()}
function drawPreview(){const p=platforms.find(x=>String(x.id)===String(previewId));if(!p)return;const frame=$("pvFrame");frame.style.width=dev==="mobile"?"390px":"100%";frame.srcdoc=fullDoc(p)}
document.querySelectorAll("[data-dev]").forEach(b=>b.onclick=()=>{dev=b.dataset.dev;drawPreview()});
$("closePreview").onclick=()=>$("previewDialog").close();$("publish").onclick=()=>{$("previewDialog").close();publish(previewId)};
/* ---------- Prospecção por localização V14 ---------- */
function saveProspectionLocation(){if(here)localStorage.setItem("radarProspectionLocationV14",JSON.stringify({...here,savedAt:new Date().toISOString()}))}
function regionCandidates(lat,lon){return [{name:"Região próxima",km:5},{name:"Região ampliada",km:10},{name:"Região de oportunidade",km:15},{name:"Região comercial",km:20}].map((r,i)=>({...r,lat:lat+[0.045,-0.06,0.075,-0.09][i],lon:lon+[0.05,0.07,-0.06,-0.1][i]}))}
async function scanOpportunityRegions(){if(!here)return;setStatus("Procurando regiões mais promissoras...");const out=[];for(const r of regionCandidates(here.lat,here.lon)){try{const d=await queryServers(overpassQuery({lat:r.lat,lon:r.lon},Math.min(5000,r.km*1000),"all"));const arr=(d.elements||[]).map((e,i)=>parseBusiness(e,i,{lat:r.lat,lon:r.lon})).filter(isValid),high=arr.filter(x=>analyze(x).score>=2).length;out.push({...r,count:arr.length,high,score:Math.min(99,45+Math.min(30,arr.length)+Math.min(24,high*2))})}catch{}}regionOpps=out.sort((a,b)=>b.score-a.score);render();setStatus("Localização salva. Regiões com maior potencial foram calculadas.")}
function renderRegions(){const mount=$("regionMount");if(!mount)return;if(!here){mount.innerHTML="";return}if(!regionOpps.length){mount.innerHTML=`<section class="panel region-panel"><div class="section-head"><h2>📍 Prospecção por região</h2><p>Sua localização está salva como referência. Encontre áreas mais distantes com maior potencial comercial.</p></div><button id="scanRegions" class="primary">🔥 Encontrar regiões com mais chances de negócio</button></section>`;return}mount.innerHTML=`<section class="panel region-panel"><div class="section-head"><h2>🔥 Regiões com maior potencial</h2><p>O Radar prioriza concentração de negócios e sinais de oportunidade, não apenas distância.</p></div><div class="region-grid">${regionOpps.slice(0,4).map(r=>`<article class="region-card"><span>~${r.km} km</span><h3>${esc(r.name)}</h3><strong>${r.score}/100</strong><p>${r.count} negócios válidos · ${r.high} com sinais de oportunidade</p><button class="secondary" data-region-lat="${r.lat}" data-region-lon="${r.lon}" data-region-name="${esc(r.name)}">Pesquisar nesta região</button></article>`).join("")}</div></section>`}
/* ---------- V21.14.0 · Criador contextual e prompts por categoria ---------- */
let aiSelectedBusiness=null;
const AI_TYPE_MAP={restaurant:"restaurant",pizza:"pizza",fast_food:"fast_food",shop:"shop",pet:"pet",market:"market",barber:"barber",salon:"salon",cafe:"cafe",gym:"gym",clinic:"clinic",hotel:"hotel",car_repair:"car_repair",bakery:"bakery",other:"other"};
const AI_PROMPT_PROFILES={
 pizza:{sections:"cardápio por categorias, pizzas tradicionais e especiais, tamanhos, sabores, meio a meio, bordas, adicionais, combos, entrega e retirada",photo:"fotografia gastronômica realista de pizzas, massas, ingredientes e forno; imagens grandes e apetitosas",notes:"não inventar sabores, preços, promoções, horários ou taxa de entrega; usar espaços editáveis quando faltarem dados"},
 restaurant:{sections:"apresentação gastronômica, cardápio por categorias, pratos, bebidas, especialidades, reservas quando aplicável, localização e contato",photo:"fotografia gastronômica coerente com o tipo de culinária, pratos e ambiente do restaurante",notes:"não inventar pratos, ingredientes, preços, avaliações, horários ou disponibilidade"},
 fast_food:{sections:"destaques, cardápio por categorias, lanches, acompanhamentos, bebidas, combos, adicionais, pedidos, entrega e retirada",photo:"fotografia profissional de lanches, ingredientes, batatas, bebidas e combos",notes:"não inventar nomes, ingredientes, preços, promoções ou taxa de entrega"},
 barber:{sections:"apresentação da barbearia, serviços, cortes, profissionais se informados, galeria, agendamento, localização e contato",photo:"fotografia editorial de barbearia, ambiente, ferramentas e cortes; sem imagens genéricas de comida",notes:"não inventar profissionais, preços, serviços, avaliações ou horários"},
 salon:{sections:"apresentação do salão, serviços, tratamentos, galeria, equipe quando informada, agendamento, localização e contato",photo:"fotografia editorial de beleza, cabelo, unhas e ambiente de salão",notes:"não inventar profissionais, preços, resultados garantidos ou avaliações"},
 shop:{sections:"vitrine, categorias, produtos, detalhes, condições de compra, atendimento, localização e contato",photo:"fotografia de produtos e composições comerciais adequadas ao segmento da loja",notes:"não inventar produtos, preços, marcas, estoque, descontos ou condições de entrega"},
 pet:{sections:"apresentação, produtos e serviços, categorias, banho e tosa se oferecidos, agendamento, localização e contato",photo:"fotografia acolhedora de animais domésticos, produtos pet e ambiente de atendimento",notes:"não inventar serviços veterinários, preços, produtos, profissionais ou horários"},
 market:{sections:"vitrine, categorias de produtos, ofertas somente quando fornecidas, localização, horário informado e contato",photo:"fotografia comercial de alimentos, bebidas e produtos de conveniência",notes:"não inventar marcas, preços, promoções, estoque ou horários"},
 cafe:{sections:"apresentação, cafés, bebidas, confeitaria, cardápio, ambiente, localização e contato",photo:"fotografia de café, bebidas, doces e ambiente de cafeteria",notes:"não inventar itens, ingredientes, preços ou horários"},
 gym:{sections:"apresentação, modalidades, estrutura, planos somente se informados, equipe quando informada, contato e visita",photo:"fotografia esportiva de academia, equipamentos e aulas em ambiente realista",notes:"não inventar planos, preços, certificações, profissionais ou resultados físicos"},
 clinic:{sections:"apresentação institucional, especialidades informadas, profissionais somente se confirmados, estrutura, contato e localização",photo:"fotografia institucional de clínica, recepção e ambientes profissionais sem sugerir procedimentos não informados",notes:"não inventar médicos, especialidades, credenciais, preços, resultados ou promessas de saúde"},
 hotel:{sections:"apresentação, acomodações, comodidades informadas, galeria, localização, contato e solicitação de reserva",photo:"fotografia profissional de hospedagem, quartos, áreas comuns e destino",notes:"não inventar tarifas, disponibilidade, comodidades, avaliações ou políticas"},
 car_repair:{sections:"apresentação, serviços automotivos, especialidades, estrutura, solicitação de orçamento, localização e contato",photo:"fotografia profissional de oficina, ferramentas, mecânica e veículos",notes:"não inventar serviços, certificações, preços, garantias ou prazos"},
 bakery:{sections:"apresentação, pães, bolos, doces, salgados, categorias do cardápio, encomendas, localização e contato",photo:"fotografia gastronômica de pães, bolos, doces e produtos de padaria",notes:"não inventar produtos, ingredientes, preços ou horários"},
 other:{sections:"apresentação, produtos ou serviços, diferenciais fornecidos, galeria, contato e localização",photo:"fotografia profissional diretamente relacionada à atividade informada",notes:"não inventar produtos, serviços, preços, avaliações, certificações ou dados comerciais"}
};
function aiProfile(type){return AI_PROMPT_PROFILES[AI_TYPE_MAP[type]||"other"]||AI_PROMPT_PROFILES.other}
function makeAIPromptOptions(b){const name=b?.name||"[NOME DO NEGÓCIO]",type=b?.type||"other",kind=labels[type]||"negócio",p=aiProfile(type),facts=[b?.phone?`Telefone confirmado: ${b.phone}`:"Telefone não informado",b?.whatsapp?`WhatsApp confirmado: ${b.whatsapp}`:"WhatsApp não informado",b?.instagram?`Instagram: ${b.instagram}`:"Instagram não informado",b?.address?`Endereço encontrado: ${b.address}`:"Endereço não informado"];const common=`Negócio: ${name}. Categoria: ${kind}. Dados disponíveis: ${facts.join("; ")}. Use somente esses dados confirmados. Não invente preços, avaliações, horários, produtos, equipe, credenciais, endereço ou condições comerciais. Quando faltar uma informação, deixe campo editável ou seção claramente marcada para o proprietário completar. O site deve ser completo, responsivo e acessível em celular e computador, com hierarquia visual forte, navegação clara, bom contraste, carregamento leve, SEO básico, chamadas para ação funcionais e identidade própria. Estruture ${p.sections}. Imagens: ${p.photo}. ${p.notes}. Não use textos de preenchimento sem sentido nem elementos decorativos aleatórios. Entregue conteúdo em português brasileiro, com títulos, textos e seções específicos para este estabelecimento.`;
return [
 {id:"premium",title:"1. Premium e sofisticado",style:"premium",desc:"Design refinado, editorial e de alto padrão.",prompt:`Crie um site ${kind.toLowerCase()} de alto padrão para ${name}, com direção de arte premium e identidade visual exclusiva. Use uma paleta elegante, tipografia editorial bem combinada, espaços generosos, composição assimétrica controlada, fotografias grandes e um hero visual marcante. Evite aparência de template genérico. ${common} Organize a página em: hero com proposta de valor, apresentação da marca, seção principal de ${p.sections}, galeria visual, diferenciais comprováveis, informações práticas e contato. Use microinterações discretas e botões destacados sem exagero.`,
 },
 {id:"modern",title:"2. Moderno e comercial",style:"modern",desc:"Visual atual, direto e focado em conversão.",prompt:`Desenvolva um site comercial moderno para ${name}, ${kind.toLowerCase()}, com identidade forte, layout modular e foco em transformar visitantes em contatos e clientes. Use cores coerentes com o segmento, tipografia contemporânea, cards bem desenhados, navegação intuitiva e chamadas para ação visíveis. ${common} Priorize uma página inicial objetiva, destaques dos principais produtos ou serviços, seção de ${p.sections}, benefícios reais, prova social somente se houver dados fornecidos, localização e contato. A experiência deve ser excelente em telas pequenas, sem excesso de efeitos ou blocos repetitivos.`,
 },
 {id:"bold",title:"3. Autêntico e marcante",style:"urban",desc:"Composição criativa, personalidade e imagens protagonistas.",prompt:`Crie para ${name}, ${kind.toLowerCase()}, um site de personalidade visual marcante, com direção de arte original inspirada no público e no posicionamento do negócio. Trabalhe com cores expressivas mas equilibradas, tipografia de impacto, blocos visuais assimétricos, imagens protagonistas e títulos curtos. Não copie marcas ou sites existentes. ${common} Dê destaque à personalidade do estabelecimento, à seção de ${p.sections}, a uma galeria forte, aos diferenciais confirmados e a um caminho de contato ou pedido muito fácil. Mantenha excelente legibilidade, organização e adaptação para celular.`,
 }
]}
function renderAIPromptOptions(b){const mount=$("aiPromptOptions");if(!mount)return;const options=makeAIPromptOptions(b);mount.innerHTML=options.map(o=>`<button type="button" class="ai-prompt-card" data-ai-prompt="${o.id}"><strong>${esc(o.title)}</strong><span>${esc(o.desc)}</span></button>`).join("");mount.dataset.options=JSON.stringify(options)}
function openAICreator(b){if(!b){alert("Para criar um site com IA, primeiro pesquise e selecione uma empresa no Radar.");return}aiSelectedBusiness=b;const d=$("aiCreatorDialog");const values={aiCreateName:b.name||"",aiCreateType:AI_TYPE_MAP[b.type]||"other",aiCreatePhone:b.phone||"",aiCreateWhatsapp:b.whatsapp||"",aiCreateInstagram:b.instagram||"",aiCreateAddress:b.address||""};for(const [id,value] of Object.entries(values)){const el=$(id);if(el)el.value=value}const brief=$("aiCreateBrief");if(brief)brief.value="";renderAIPromptOptions(b);const context=$("aiCreateContext");if(context)context.textContent=`Empresa selecionada: ${b.name} · ${labels[b.type]||"Estabelecimento"}. Os dados encontrados foram preenchidos abaixo.`;const status=$("aiCreateStatus");if(status)status.textContent="Dados preenchidos a partir da empresa selecionada. Confira e escolha uma proposta ou escreva seu próprio prompt.";if(d&&!d.open)d.showModal()}
async function createSiteWithAI(){
 const name=$("aiCreateName")?.value.trim(),type=$("aiCreateType")?.value||"other",instruction=$("aiCreateBrief")?.value.trim(),style=$("aiCreateStyle")?.value||"modern",status=$("aiCreateStatus"),button=$("aiCreateSubmit");
 if(!aiSelectedBusiness){if(status)status.textContent="Selecione uma empresa nos resultados do Radar antes de criar o site.";return}
 if(!name||!instruction){if(status)status.textContent="Informe o nome do negócio e descreva o site desejado.";return}
 button.disabled=true;button.textContent="⏳ Criando site…";if(status)status.textContent="A IA está planejando o conteúdo e a estrutura. Isso pode levar alguns segundos.";
 try{
  const payload={name,type,instruction,style,sourceBusinessId:aiSelectedBusiness.id,phone:$("aiCreatePhone")?.value.trim(),whatsapp:$("aiCreateWhatsapp")?.value.trim(),instagram:$("aiCreateInstagram")?.value.trim(),address:$("aiCreateAddress")?.value.trim()};
  const response=await fetch("/api/ai/site-create",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)}),data=await response.json().catch(()=>({}));
  if(!response.ok||!data.ok||!data.project)throw new Error(data.error||"Não foi possível criar o site.");
  if(!serverSyncReady){const synced=await syncServerState();if(!synced)throw new Error("Não foi possível sincronizar com o servidor. O projeto não foi criado para evitar sobrescrever dados existentes.");}
  const generated=data.project;let project=norm(generated);
  // Reaplica as decisões visuais geradas depois da normalização do editor legado.
  for(const key of ["title","description","c1","c2","backgroundColor","textColor","surfaceColor","font","headingSize","bodySize","dark","btn","visualStyle","layoutVariant","items","sections","phone","whatsapp","instagram","address"]) if(generated[key]!==undefined)project[key]=generated[key];
  project.aiGenerated=true;project.aiModel=data.model||generated.aiModel||"openrouter/free";project.createdAt=generated.createdAt||new Date().toISOString();project.updatedAt=new Date().toISOString();
  rotateSiteImages(project);
  if(Array.isArray(project.designProposals)&&project.designProposals[0])Object.assign(project.designProposals[0],{font:project.font,shape:project.btn,hero:project.layoutVariant,density:project.density,dark:project.dark,visualStyle:project.visualStyle,c1:project.c1,c2:project.c2});
  platforms.push(project);save({sync:false});
  const persisted=await persistServerState();
  $("aiCreatorDialog").close();
  openEditor(project,"create");
  if(persisted){if(status)status.textContent="Site criado e confirmado no armazenamento do servidor. Revise as informações e personalize as imagens.";setStatus(`Site “${project.name}” criado e sincronizado com o servidor.`)}
  else{if(status)status.textContent="A IA criou o site, mas o servidor não confirmou o salvamento. O projeto permanece neste navegador; verifique a conexão e tente sincronizar antes de trocar de dispositivo.";setStatus(`Site “${project.name}” criado localmente, mas a sincronização com o servidor falhou.`,true)}
 }catch(error){if(status)status.textContent=error.message||"Falha ao criar o site.";}
 finally{button.disabled=false;button.textContent="✨ Gerar meu site"}
}

/* ---------- Localização e eventos globais ---------- */
function getPos(o){return new Promise((ok,bad)=>navigator.geolocation.getCurrentPosition(ok,bad,o))}
$("locate").onclick=async()=>{if(!navigator.geolocation){setStatus("Este navegador não suporta localização. Digite a cidade.",true);return}setStatus("Obtendo sua localização...");let pos;
 try{pos=await getPos({enableHighAccuracy:true,timeout:8000,maximumAge:60000})}catch(e){if(e.code===1){setStatus("Permissão de localização negada. Ative a localização para este site.",true);return}
  try{pos=await getPos({enableHighAccuracy:false,timeout:12000,maximumAge:300000})}catch{setStatus("Não foi possível obter sua localização (abra por https/localhost). Digite a cidade manualmente.",true);return}}
 const lat=pos.coords.latitude,lon=pos.coords.longitude;let label=`${lat.toFixed(5)}, ${lon.toFixed(5)}`;
 try{const d=await getJSON("https://nominatim.openstreetmap.org/reverse?"+new URLSearchParams({format:"jsonv2",lat,lon}),6000),a=d.address||{};const t=[a.suburb||a.neighbourhood,a.city||a.town||a.municipality||a.village,a.state].filter(Boolean).join(", ");if(t)label=t}catch{}
 here={lat,lon,label};saveProspectionLocation();$("location").value=label;setStatus("Localização encontrada e salva. Pesquisando negócios próximos...");await search();scanOpportunityRegions()};
$("search").onclick=search;$("location").addEventListener("keydown",e=>{if(e.key==="Enter")search()});
$("aiCreateClose")?.addEventListener("click",()=>$("aiCreatorDialog").close());$("aiCreateSubmit")?.addEventListener("click",createSiteWithAI);
$("projectClose").onclick=()=>$("projectDialog").close();$("closeServicePreview").onclick=()=>$("servicePreviewDialog").close();$("closeServicePreview2").onclick=()=>$("servicePreviewDialog").close();
if(!window.__RADAR_CUSTOM_SITE_ID__){renderServiceCentral();renderSalesPipeline();syncServerState();}
document.addEventListener("click",e=>{const g=s=>e.target.closest(s);let x;
if(x=g("[data-open-project]")){openProjectChooser();return}
if(x=g("[data-project]")){const d=$("projectDialog");if(d&&d.open){const key=x.dataset.project,b=projectBusiness(d);d.close();openService(key,b)}return}
if(x=g("[data-open-service]")){const pr=serviceProjects().find(y=>String(y.id)===String(x.dataset.openService));if(pr)openService(pr.module,platforms.find(p=>p.id===pr.businessId)||null,pr);return}
if(x=g("[data-preview-service]")){openServicePreview(x.dataset.previewService);return}
if(x=g("[data-delete-service]")){if(confirm("Apagar este projeto salvo? Esta ação não pode ser desfeita.")){try{const a=serviceProjects().filter(y=>String(y.id)!==String(x.dataset.deleteService));localStorage.setItem(SERVICE_KEY,JSON.stringify(a));renderServiceCentral();setStatus("Projeto apagado.")}catch(err){console.error(err);setStatus("Não foi possível excluir este projeto.",true)}}return}
if(x=g("[data-ai-site]")){const b=results.find(r=>String(r.id)===String(x.dataset.aiSite));if(b){const sale=saleForBusiness(b);sale.analysis=analyze(b);sale.selectedBusiness={id:b.id,name:b.name,type:b.type,phone:b.phone,whatsapp:b.whatsapp,instagram:b.instagram,address:b.address,distance:b.distance,website:b.website||""};advanceSale(sale.id,"analyze");openAICreator(b)}return}
if(x=g("[data-ai-prompt]")){const options=JSON.parse($("aiPromptOptions")?.dataset.options||"[]"),chosen=options.find(o=>o.id===x.dataset.aiPrompt);if(chosen){$("aiCreateBrief").value=chosen.prompt;$("aiCreateStyle").value=chosen.style;document.querySelectorAll(".ai-prompt-card").forEach(el=>el.classList.toggle("selected",el===x));const status=$("aiCreateStatus");if(status)status.textContent="Proposta inserida. Você pode editar, complementar ou substituir o texto antes de gerar."}return}
if(x=g("[data-save-lead]")){const b=results.find(r=>String(r.id)===String(x.dataset.saveLead));saveLeadFromResult(b);return}
 if(x=g("[data-marketing]")){openMarketing(x.dataset.marketing);return}
if(x=g("#scanRegions")){scanOpportunityRegions();return}
if(x=g("[data-region-lat]")){here={lat:+x.dataset.regionLat,lon:+x.dataset.regionLon,label:x.dataset.regionName};saveProspectionLocation();$("location").value=x.dataset.regionName;search();return}
if(x=g(".create")){const b=results.find(r=>r.id===x.dataset.id);if(b){const sale=saleForBusiness(b);sale.analysis=analyze(b);sale.selectedBusiness={id:b.id,name:b.name,type:b.type,phone:b.phone,whatsapp:b.whatsapp,instagram:b.instagram,address:b.address,distance:b.distance,website:b.website||""};advanceSale(sale.id,"analyze");openProjectChooser(b)}return}
if(x=g(".create-project-btn")){const b=results.find(r=>String(r.id)===String(x.dataset.id));if(b){const sale=saleForBusiness(b);sale.analysis=analyze(b);sale.selectedBusiness={id:b.id,name:b.name,type:b.type,phone:b.phone,whatsapp:b.whatsapp,instagram:b.instagram,address:b.address,distance:b.distance,website:b.website||""};advanceSale(sale.id,"analyze");openProjectChooser(b)}return}
if(x=g("[data-review-project]")){const p=platforms.find(p=>String(p.id)===String(x.dataset.reviewProject));if(p){openEditor(p,"adm");tab="final";renderTab();showSiteReview()}return}
if(x=g("[data-domain-project]")){const p=platforms.find(p=>String(p.id)===String(x.dataset.domainProject));if(p){openEditor(p,"adm");tab="final";renderTab()}return}
if(x=g("[data-adm]")){const p=platforms.find(p=>p.id===x.dataset.adm);if(p&&!editorMode){window.open("/?editor="+encodeURIComponent(p.id),"_blank","noopener");return}openEditor(p,"adm");return}
if(x=g("[data-edit]")){const p=platforms.find(p=>p.id===x.dataset.edit);if(p&&!editorMode){window.open("/?editor="+encodeURIComponent(p.id),"_blank","noopener");return}openEditor(p,"edit");return}
if(x=g("[data-preview]")){openPreview(x.dataset.preview);return}
if(x=g("[data-publish]")){publish(x.dataset.publish);return}
if(x=g("[data-admlink]")){const p=platforms.find(p=>p.id===x.dataset.admlink),{url}=shareLink(p,"adm");copy(url);alert("Link do ADM copiado. Quem abrir este link edita esta plataforma no próprio navegador e publica um novo link:\n\n"+url);return}
if(x=g("[data-dl]")){const p=platforms.find(p=>p.id===x.dataset.dl),a=document.createElement("a");a.href=URL.createObjectURL(new Blob([fullDoc(p)],{type:"text/html"}));a.download=(p.name||"site").replace(/[^\w-]+/g,"-")+".html";a.click();return}
if(x=g("[data-del]")){if(confirm("Excluir esta plataforma? Esta ação não pode ser desfeita.")){try{platforms=platforms.filter(p=>String(p.id)!==String(x.dataset.del));save();setStatus("Projeto excluído.")}catch(err){console.error(err);setStatus("Não foi possível excluir este projeto.",true)}}return}
if(x=g("[data-send-demo]")){sendDemo(x.dataset.sendDemo);return}
if(x=g("[data-demo-status]")){refreshDemoStatus(x.dataset.demoStatus);return}
if(x=g("[data-guided]")){const act=x.dataset.guided,id=x.dataset.sale,s=sales.find(v=>String(v.id)===String(id));if(act==="start"){startGuided();return}if(act==="analyze"&&s){advanceSale(id,"approach",{analysisConfirmedAt:new Date().toISOString()});return}if(act==="approach"&&s){const b=results.find(v=>v.name===s.name)||s.selectedBusiness;if(b&&b.id!==undefined&&results.some(v=>String(v.id)===String(b.id))){openMarketing(b.id)}else{alert("A empresa está salva no cadastro, mas não está na lista de resultados atual. Pesquise novamente para preparar a abordagem.")}return}if(act==="create"&&s){const b=results.find(v=>v.name===s.name)||s.selectedBusiness;if(!b){alert("Pesquise novamente para abrir os dados completos desta empresa.");return}openProjectChooser(b);return}if(act==="details"&&s){alert(`Cliente: ${s.name}\nEtapa: ${SALES_STAGES[stageIndex(s.stage)].label}\nServiço: ${s.service||"Ainda não escolhido"}\nValor: R$ ${Number(s.price||0).toFixed(2)}\nVisualização: ${s.demoViewedAt||"pendente"}\nAprovação: ${s.approvedAt||"pendente"}`);return}}
if(x=g(".pipeline-next")){const id=x.dataset.sale,next=x.dataset.next,s=sales.find(v=>String(v.id)===String(id));if(!s)return;if(next==="paid"){const price=Number($("salePrice")?.value||s.price||0);if(!price){alert("Informe o valor contratado antes de gerar a cobrança.");return}fetch("/api/payment/create",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({title:`${s.service||"Projeto"} — ${s.name}`,amount:price,externalReference:s.id})}).then(r=>r.json().then(d=>({ok:r.ok,data:d}))).then(({ok,data})=>{if(ok&&data.checkoutUrl){s.paymentStatus="checkout_created";s.price=price;s.updatedAt=new Date().toISOString();localStorage.setItem(SALES_KEY,JSON.stringify(sales));renderSalesPipeline();window.open(data.checkoutUrl,"_blank","noopener");}else{advanceSale(id,"paid",{price,paymentStatus:"manual_pending"});alert(data?.error||"A cobrança automática ainda não está configurada. O projeto foi registrado como pago/pendente para você não perder o fluxo.")}}).catch(()=>{advanceSale(id,"paid",{price,paymentStatus:"manual_pending"});alert("O backend de pagamento ainda não está conectado. O fluxo foi registrado para você continuar sem perder o cliente.")});return}if(next==="published"){const p=platforms.find(v=>String(v.id)===String(s.businessId)||v.name===s.name);if(!p){alert("Crie e salve o site deste cliente antes de publicar.");return}publish(p.id);return}if(next==="domain"){const domain=$("saleDomain")?.value.trim()||s.domain;if(!domain){alert("Informe o domínio do cliente antes de conectar.");return}advanceSale(id,next,{domain});alert("Domínio registrado no projeto. A conexão real será executada pelo backend seguro.");return}advanceSale(id,next);return}
if(x=g("[data-sale-select]")){const s=sales.find(v=>String(v.id)===String(x.dataset.saleSelect));if(s){sales=[...sales.filter(v=>v.id!==s.id),s];localStorage.setItem(SALES_KEY,JSON.stringify(sales));renderSalesPipeline()}return}
if(x=g("[data-sale-refresh]")){renderSalesPipeline();return}
if(x=g("[data-copy]")){copy(x.dataset.copy);x.textContent="✓ Copiado";setTimeout(()=>x.textContent="Copiar telefone",900);return}
});
document.querySelectorAll("[data-filter]").forEach(b=>b.onclick=()=>{filter=b.dataset.filter;document.querySelectorAll("[data-filter]").forEach(x=>x.classList.toggle("active",x===b));render()});
/* ---------- Links públicos: rota curta /site/:id ---------- */
function renderPublicSite(p,demoId=null,approvalToken=null){
 const pp=norm(p);const bookingTypes=["restaurant","pizza","fast_food","barber","salon","pet","gym","clinic","hotel","car_repair"];const hasBooking=moduleOn(pp,"booking")||moduleOn(pp,"reservations")||bookingTypes.includes(String(pp.type||"").toLowerCase());const isReservation=moduleOn(pp,"reservations")||["restaurant","pizza","fast_food"].includes(String(pp.type||"").toLowerCase());
 document.title=pp.title||pp.name;
 document.querySelectorAll('link[rel="stylesheet"]').forEach(x=>x.remove());
 document.head.insertAdjacentHTML("beforeend","<style>"+siteCSS(pp)+".booking-page{min-height:100vh;padding:18px 14px 48px}.booking-page .booking-close a{display:inline-flex;align-items:center;min-height:48px;border:1.5px solid rgba(128,128,128,.45);color:inherit;text-decoration:none;padding:12px 18px;border-radius:999px;font-weight:800}</style>");
 const serviceList=(pp.services&&pp.services.length?pp.services:pp.items||[]).map(x=>'<option value="'+esc(x.name||'')+'">'+esc(x.name||'')+(x.price?' — '+esc(money(x.price)):'')+'</option>').join('');
 const staffList=(pp.staff||[]).map(x=>'<option value="'+esc(x.name||'')+'">'+esc(x.name||'')+'</option>').join('');
 const bookingPage=new URLSearchParams(location.search).get('agendamento')==='1';
 if(bookingPage&&hasBooking&&!isReservation){
   const back=location.pathname;
   document.body.innerHTML='<main class="booking-page"><div class="booking-sheet"><div class="booking-close"><a href="'+esc(back)+'">← Voltar ao site</a></div><p class="booking-brand">'+esc(pp.name)+'</p><h1 class="booking-heading">Agende seu atendimento</h1><p class="booking-sub">Preencha as informações abaixo para solicitar seu agendamento.</p><form class="booking-form-public" id="publicAppointmentForm"><label class="booking-field"><span>Seu nome completo</span><input name="name" placeholder="Ex.: Maria Silva" autocomplete="name" required></label><label class="booking-field"><span>Telefone / WhatsApp</span><input name="contact" placeholder="(DDD) 99999-9999" autocomplete="tel" required></label>'+(serviceList?'<label class="booking-field"><span>Serviço</span><select name="service" required><option value="">Escolha o serviço</option>'+serviceList+'</select></label>':'')+'<div class="booking-two"><label class="booking-field"><span>Data desejada</span><input name="date" type="date" min="'+new Date().toISOString().slice(0,10)+'" required></label><label class="booking-field"><span>Horário desejado</span><input name="time" type="time" required></label></div><label class="booking-field"><span>Observações (opcional)</span><textarea name="notes" placeholder="Algo mais que devemos saber?"></textarea></label><button class="booking-submit" type="submit">Continuar pelo WhatsApp</button></form></div></main>';
   document.getElementById('publicAppointmentForm').addEventListener('submit',e=>{e.preventDefault();const fd=new FormData(e.currentTarget);let n=String(pp.whatsapp||'').replace(/\D/g,'');if(n.length===10||n.length===11)n='55'+n;if(!n){alert('O WhatsApp do estabelecimento não está cadastrado.');return}const msg='Olá! Gostaria de solicitar um agendamento. Nome: '+fd.get('name')+'; Data: '+fd.get('date')+'; Horário: '+fd.get('time')+'; Serviço: '+(fd.get('service')||'não informado')+'; Observações: '+(fd.get('notes')||'nenhuma')+'; Contato: '+fd.get('contact');location.href='https://wa.me/'+n+'?text='+encodeURIComponent(msg)});
   return;
 }
 if(bookingPage&&hasBooking&&isReservation){
   const back=location.pathname;
   document.body.innerHTML='<main class="booking-page"><div class="booking-sheet"><div class="booking-close"><a href="'+esc(back)+'">← Voltar ao site</a></div><p class="booking-brand">'+esc(pp.name)+'</p><h1 class="booking-heading">'+(isReservation?'Reserve sua mesa':'Solicite um agendamento')+'</h1><p class="booking-sub">Preencha as informações abaixo para solicitar sua reserva.</p><form class="booking-form-public" id="publicBookingForm"><label class="booking-field"><span>Seu nome completo</span><input name="name" placeholder="Ex.: Maria Silva" autocomplete="name" required></label><div class="booking-two"><label class="booking-field"><span>Telefone / WhatsApp</span><input name="contact" placeholder="(DDD) 99999-9999" autocomplete="tel" required></label><label class="booking-field"><span>E-mail (opcional)</span><input name="email" type="email" placeholder="voce@email.com" autocomplete="email"></label></div><div class="booking-two"><label class="booking-field"><span>'+(isReservation?'Data da reserva':'Data desejada')+'</span><input name="date" type="date" min="'+new Date().toISOString().slice(0,10)+'" required></label><label class="booking-field"><span>Quantidade de pessoas</span><input name="people" type="number" min="1" max="30" value="2" required></label></div><label class="booking-field"><span>Horários disponíveis</span><select name="time" required disabled><option value="">Escolha uma data para consultar horários</option></select></label><div id="tableChoiceWrap" hidden><label class="booking-field"><span>Mesa disponível</span><select name="tableId"><option value="">Selecione uma mesa</option></select></label></div><label class="booking-field"><span>Observações (opcional)</span><textarea name="notes" placeholder="Algo mais que devemos saber?"></textarea></label><label class="booking-consent"><input name="consent" type="checkbox" required><span>Concordo com o uso das informações para tratar esta reserva.</span></label><button class="booking-submit" type="submit">Confirmar reserva</button><div class="booking-status" id="bookingStatus" role="status" aria-live="polite"></div><p style="font-size:12px;opacity:.75">A confirmação ocorre automaticamente apenas quando o banco confirma a disponibilidade. Não pague nem considere reservado antes de ver a confirmação.</p></form><section id="rescheduleReservation" style="margin-top:28px;border-top:1px solid #ddd;padding-top:18px"><h2 style="font-size:20px">Remarcar uma reserva</h2><p style="font-size:13px">Use o código e o token recebidos na confirmação. O horário antigo só é liberado quando o novo estiver garantido.</p><form id="rescheduleReservationForm" class="booking-form-public"><label class="booking-field"><span>Código da reserva</span><input name="id" placeholder="Código recebido na confirmação" required></label><label class="booking-field"><span>Token da reserva</span><input name="cancellationToken" placeholder="Token recebido na confirmação" required></label><div class="booking-two"><label class="booking-field"><span>Nova data</span><input name="date" type="date" required min="'+new Date().toISOString().slice(0,10)+'"></label><label class="booking-field"><span>Novo horário</span><input name="time" type="time" required></label></div><div class="booking-two"><label class="booking-field"><span>Pessoas</span><input name="people" type="number" min="1" max="30" value="2" required></label><label class="booking-field"><span>Mesa (se houver)</span><input name="tableId" placeholder="ID da mesa, se houver"></label></div><button class="booking-submit" type="submit">Remarcar reserva</button><div class="booking-status" id="rescheduleStatus" role="status" aria-live="polite"></div></form></section><section id="cancelReservation" style="margin-top:28px;border-top:1px solid #ddd;padding-top:18px"><h2 style="font-size:20px">Cancelar uma reserva</h2><p style="font-size:13px">Use o código e o token recebidos na confirmação.</p><form id="cancelReservationForm" class="booking-form-public"><label class="booking-field"><span>Código da reserva</span><input name="id" placeholder="Código recebido na confirmação" required></label><label class="booking-field"><span>Token de cancelamento</span><input name="cancellationToken" placeholder="Token recebido na confirmação" required></label><button class="booking-submit" type="submit">Cancelar reserva</button><div class="booking-status" id="cancelStatus" role="status" aria-live="polite"></div></form></section></div></main>';
   const form=document.getElementById('publicBookingForm'), dateInput=form.elements.date, peopleInput=form.elements.people, timeSelect=form.elements.time, tableWrap=document.getElementById('tableChoiceWrap'), tableSelect=form.elements.tableId, status=document.getElementById('bookingStatus');
   let availableSlots=[];
   async function refreshAvailability(){
     timeSelect.innerHTML='<option value="">Consultando horários…</option>';timeSelect.disabled=true;tableWrap.hidden=true;tableSelect.required=false;tableSelect.innerHTML='<option value="">Selecione uma mesa</option>';availableSlots=[];
     if(!dateInput.value)return;
     try{const u=new URLSearchParams({siteId:String(pp.id||''),date:dateInput.value,people:String(peopleInput.value||2)});const r=await fetch('/api/public/booking-availability?'+u.toString(),{cache:'no-store'});const d=await r.json();if(!r.ok)throw new Error(d.error||'Falha ao consultar horários');availableSlots=d.slots||[];timeSelect.innerHTML='<option value="">'+(availableSlots.length?'Selecione um horário':'Não há horários disponíveis nesta data')+'</option>'+availableSlots.map(x=>'<option value="'+esc(x.time)+'">'+esc(x.time)+(x.mode==='capacity'?' · '+x.remaining+' lugares restantes':' · '+x.tables.length+' mesas disponíveis')+'</option>').join('');timeSelect.disabled=!availableSlots.length;}catch(e){timeSelect.innerHTML='<option value="">Não foi possível consultar horários</option>';status.classList.add('show');status.textContent=e.message;}}
   dateInput.addEventListener('change',refreshAvailability);peopleInput.addEventListener('change',refreshAvailability);
   timeSelect.addEventListener('change',()=>{const slot=availableSlots.find(x=>x.time===timeSelect.value);tableWrap.hidden=!(slot&&slot.mode==='tables');tableSelect.required=!!(slot&&slot.mode==='tables');tableSelect.innerHTML='<option value="">Selecione uma mesa</option>'+(slot&&slot.mode==='tables'?slot.tables.map(t=>'<option value="'+esc(t.id)+'">'+esc(t.label)+' · '+t.seats+' lugares</option>').join(''):'');});
   form.addEventListener('submit',async function(e){e.preventDefault();const btn=form.querySelector('button[type="submit"]'),fd=new FormData(form),slot=availableSlots.find(x=>x.time===fd.get('time'));if(!slot){status.classList.add('show');status.textContent='Escolha um horário disponível atualizado antes de continuar.';return}if(slot.mode==='tables'&&!fd.get('tableId')){status.classList.add('show');status.textContent='Selecione uma mesa disponível.';return}btn.disabled=true;btn.textContent='Confirmando…';status.classList.add('show');status.textContent='Validando e confirmando sua reserva…';const payload={siteId:String(pp.id||''),name:fd.get('name'),contact:fd.get('contact'),email:fd.get('email'),date:fd.get('date'),time:fd.get('time'),people:fd.get('people'),mode:slot.mode,tableId:slot.mode==='tables'?fd.get('tableId'):null,dietaryRestrictions:fd.get('dietaryRestrictions'),notes:fd.get('notes'),kind:'reservation'};try{const r=await fetch('/api/intake/reservations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}),d=await r.json();if(!r.ok)throw new Error(d.error||'Não foi possível confirmar agora.');const rv=d.reservation||{};status.innerHTML='Reserva <b>CONFIRMADA</b>.<br>Código: <b>'+esc(rv.id||d.id||'')+'</b><br>Data e horário: '+esc(rv.date||payload.date)+' às '+esc(String(rv.time||payload.time).slice(0,5))+'<br>Pessoas: '+esc(rv.people||payload.people)+(rv.tableId?'<br>Mesa: '+esc(slot.tables.find(t=>String(t.id)===String(rv.tableId))?.label||rv.tableId):'')+'<br><br><b>Guarde também este token de cancelamento:</b><br><code>'+esc(rv.cancellationToken||'Não retornado')+'</code><br><small>O token é privado. Não compartilhe com outras pessoas.</small>';form.querySelectorAll('input,select,textarea,button').forEach(x=>x.disabled=true);btn.textContent='Reserva confirmada';}catch(err){status.textContent=err.message||'Não foi possível confirmar. Atualize os horários e tente novamente.';btn.disabled=false;btn.textContent='Tentar novamente';await refreshAvailability();}});
   document.getElementById('rescheduleReservationForm').addEventListener('submit',async e=>{e.preventDefault();const f=e.currentTarget,b=f.querySelector('button'),st=document.getElementById('rescheduleStatus'),fd=new FormData(f);b.disabled=true;st.classList.add('show');st.textContent='Remarcando…';try{const r=await fetch('/api/public/reservations/reschedule',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:fd.get('id'),cancellationToken:fd.get('cancellationToken'),date:fd.get('date'),time:fd.get('time'),people:fd.get('people'),tableId:fd.get('tableId')||null})}),d=await r.json();if(!r.ok)throw new Error(d.error||'Não foi possível remarcar.');st.textContent=d.message+' Novo horário: '+d.reservation.date+' às '+String(d.reservation.time).slice(0,5)+'.';b.disabled=false;await refreshAvailability();}catch(err){st.textContent=err.message;b.disabled=false;}});
   document.getElementById('cancelReservationForm').addEventListener('submit',async e=>{e.preventDefault();const f=e.currentTarget,b=f.querySelector('button'),st=document.getElementById('cancelStatus'),fd=new FormData(f);b.disabled=true;st.classList.add('show');st.textContent='Cancelando…';try{const r=await fetch('/api/public/reservations/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:fd.get('id'),cancellationToken:fd.get('cancellationToken')})}),d=await r.json();if(!r.ok)throw new Error(d.error||'Não foi possível cancelar.');st.textContent=d.message;f.reset();await refreshAvailability();}catch(err){st.textContent=err.message;b.disabled=false;}});
   return;
 }
 document.body.innerHTML=siteHTML(pp);
 const cartTag=cartScriptTag(pp);if(cartTag){const sc=document.createElement('script');sc.textContent=cartTag.replace(/^<script>/,'').replace(/<\/script>$/,'');document.body.appendChild(sc)}
 document.querySelectorAll('[data-open-booking]').forEach(el=>el.addEventListener('click',e=>{e.preventDefault();location.href=location.pathname+'?agendamento=1'}));
 if(hasBooking){const nav=document.querySelector(".nav");const label=isReservation?"Fazer reserva":"Agendar horário";const link="<a class=\"btn booking-open\" style=\"display:inline-flex;align-items:center;justify-content:center;min-height:46px;padding:12px 18px;margin:8px 0;background:var(--c1,#b88b43);color:#fff!important;border-radius:999px;text-decoration:none;font-weight:800;position:relative;z-index:30\" href=\"?agendamento=1\">📅 "+label+"</a>";if(nav){if(!nav.querySelector(".booking-open")){nav.insertAdjacentHTML("beforeend",link);nav.style.flexWrap="wrap";}}else{const header=document.createElement("div");header.className="booking-essential-cta";header.style.cssText="position:relative;z-index:30;display:flex;justify-content:center;padding:14px 18px;background:#fff;border-bottom:1px solid #e5e1d9";header.innerHTML=link;document.body.insertBefore(header,document.body.firstChild);}const hero=document.querySelector(".hero");if(hero&&!document.querySelector(".booking-open")){const cta=document.createElement("div");cta.className="booking-hero-cta";cta.style.cssText="padding:16px 20px 0;display:flex;justify-content:flex-start;background:var(--surface,#fff)";cta.innerHTML=link;hero.insertAdjacentElement("afterend",cta);}}
 if(demoId){const bar=document.createElement('aside');bar.className='demo-approval-bar';bar.innerHTML=`<div><b>Prévia exclusiva para ${esc(pp.name)}</b><p>Este é um projeto de demonstração para avaliação.</p></div><button id="approveDemo">✅ Aprovar demonstração</button><small id="demoFeedback"></small>`;document.body.appendChild(bar);fetch(`/api/demo/${encodeURIComponent(demoId)}/event`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({event:'viewed'})}).catch(()=>{});bar.querySelector('#approveDemo').onclick=async()=>{if(!confirm('Confirmar que você aprova esta demonstração?'))return;const b=bar.querySelector('#approveDemo');b.disabled=true;try{const r=await fetch(`/api/demo/${encodeURIComponent(demoId)}/event`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({event:'approved',approvalToken:approvalToken||''})});const d=await r.json();if(!r.ok)throw new Error(d.error||'Falha');bar.querySelector('#demoFeedback').textContent='Aprovação registrada. Obrigado!';b.textContent='✅ Aprovado'}catch(e){bar.querySelector('#demoFeedback').textContent='Não foi possível registrar a aprovação agora. Entre em contato com a empresa.';b.disabled=false}}}
}
async function openServerSite(id,isDemo){
  try{
    const r=await fetch(`/api/site/${encodeURIComponent(id)}${isDemo?"?demo=1":""}`,{cache:"no-store"});
    const d=await r.json().catch(()=>({}));
    if(!r.ok||!d?.platform)throw new Error(d?.error||`Servidor HTTP ${r.status}`);
    renderPublicSite(d.platform,isDemo?d.sale?.id:null,new URLSearchParams(location.search).get('aprovacao'));
  }catch(e){
    document.body.innerHTML=`<main style="font:16px system-ui;padding:32px;max-width:760px;margin:auto"><h1>Site indisponível</h1><p>O endereço existe, mas o projeto não foi localizado no armazenamento público do Radar.</p><p style="opacity:.7">Detalhe: ${esc(String(e.message||e))}</p></main>`;
  }
}
const qs=new URLSearchParams(location.search),admQ=qs.get("adm"),editorQ=qs.get("editor"),sitePath=location.pathname.match(/^\/site\/(p\/)?([^/]+)\/?$/);
if(window.__RADAR_CUSTOM_SITE_ID__){
  document.documentElement.classList.add("public-site-mode");
  openServerSite(String(window.__RADAR_CUSTOM_SITE_ID__),false);
}else if(sitePath){
  document.documentElement.classList.add("public-site-mode");
  openServerSite(decodeURIComponent(sitePath[2]),!sitePath[1]);
}else if(admQ){
  platforms=platforms.map(x=>norm(x));localStorage.setItem(KEY,JSON.stringify(platforms));renderPlatforms();
  const p=dec(admQ);if(p){const pp=norm(p),i=platforms.findIndex(x=>x.id===pp.id);if(i<0)platforms.push(pp);save();openEditor(i<0?pp:platforms[i],"adm")}
}else if(editorQ){
  document.body.classList.add("visual-editor-mode");
  (async()=>{await syncServerState();const project=platforms.find(x=>String(x.id)===String(editorQ));if(project){openEditor(project,"edit");return;}document.body.innerHTML="<main style=\"font:16px system-ui;padding:40px\"><h1>Projeto não encontrado</h1><p>Não foi possível localizar este projeto no armazenamento do Radar. Volte ao painel e confira se ele foi salvo no servidor.</p><a href=\"/\">Voltar ao Radar</a></main>";})();
}else{platforms=platforms.map(x=>norm(x));localStorage.setItem(KEY,JSON.stringify(platforms));renderPlatforms()}

/* ---------- V21.20.0: Central de gerenciamento ---------- */
let centralData=null,centralMe=null,centralUsersData=null;
const centralMoney=v=>"R$ "+Number(v||0).toFixed(2).replace(".",",");
function centralPeriodQuery(){
 const from=$("centralFrom")?.value,to=$("centralTo")?.value;
 const q=new URLSearchParams();
 if(from&&to){q.set("from",from);q.set("to",to)}else q.set("days",$("centralDays")?.value||"30");
 return q.toString();
}
async function loadCentral(){
 const panel=$("centralPanel");if(!panel||window.__RADAR_CUSTOM_SITE_ID__)return;
 try{
  const meResponse=await fetch("/api/auth/me",{cache:"no-store"});
  const me=await meResponse.json().catch(()=>({}));
  if(meResponse.ok&&me.ok){centralMe=me;$("centralWho").textContent=`Você entrou como ${me.auth.username} · papel ${me.auth.role}${me.auth.siteAccess==="all"?" · todos os sites":me.auth.siteAccess==="selected"?` · limitado a ${me.auth.siteIds.length} site(s)`:" · nenhum site associado"}.`;$("centralUsersWrap").hidden=me.auth.role!=="dono";if($("centralBackupWrap"))$("centralBackupWrap").hidden=me.auth.role!=="dono";if(me.auth.role==="dono"){loadCentralUsers();loadCentralAudit();loadBackupPanel();if(typeof loadDomainExpiryAlerts==="function")loadDomainExpiryAlerts()}}
  const r=await fetch("/api/admin/central?"+centralPeriodQuery(),{cache:"no-store"});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível carregar a central.");
  centralData=d;renderCentral();
 }catch(e){$("centralStatus").textContent="Não foi possível carregar a central agora: "+(e.message||e)}
}
function renderCentral(){
 if(!centralData)return;
 const t=centralData.totals,p=centralData.period;
 $("centralStatus").textContent=`Período ${p.from} a ${p.to} (${p.timezone}). Receita = pedidos não cancelados; pagamento aprovado é o confirmado pelo Mercado Pago.`;
 $("centralSummary").innerHTML=[
  [centralMoney(t.revenue),"receita de pedidos"],[t.orders,"pedidos"],[centralMoney(t.averageTicket),"ticket médio"],
  [`${t.cancelledOrders} (${String(t.cancellationRate).replace(".",",")}%)`,"cancelamentos"],[t.reservations,"reservas"],
  [centralMoney(t.approvedAmount),"pagamentos aprovados"],[t.visits,"visitas aos sites"],[t.criticalStockItems,"itens em estoque crítico"],
  [`${t.publishedSites}/${t.sites}`,"sites publicados"],
  [(t.peakHours||[]).map(h=>`${String(h.hour).padStart(2,"0")}h (${h.orders})`).join(" · ")||"—","horários de pico"],
 ].map(([v,l])=>`<div><strong>${esc(v)}</strong><span>${esc(l)}</span></div>`).join("");
 const sites=centralData.sites||[];
 $("centralSites").innerHTML=sites.length?sites.map(site=>`<article class="platform"><div><h3><label><input type="checkbox" data-central-site="${esc(site.id)}"> ${esc(site.name)}</label></h3><span class="chip">${site.published?"🟢 Publicado":"⚪ Rascunho"}</span>${site.customDomain?` <span class="chip">🌍 ${esc(site.customDomain)} · ${esc(site.domainStatus||"pendente")}</span>`:""}${site.paymentConnected?' <span class="chip">💳 Mercado Pago conectado</span>':""}</div><p>Receita <b>${centralMoney(site.orders.revenue)}</b> · ${site.orders.orders} pedido(s) · ticket ${centralMoney(site.orders.averageTicket)} · cancelados ${site.orders.cancelledOrders} (${String(site.orders.cancellationRate).replace(".",",")}%)<br>Reservas ${site.reservations.reservations} · pagamentos aprovados ${site.payments.approved} (${centralMoney(site.payments.approvedAmount)}) · pendentes ${site.payments.pending} · visitas ${site.visits}<br>Última publicação: <b>${esc(fmtDateTime(site.lastPublishedAt))}</b>${site.publishCount?` · ${site.publishCount} publicação(ões)`:""}${site.criticalStockCount?`<br>⚠️ Estoque crítico: ${site.criticalStock.map(i=>`${esc(i.name)} (${i.stock})`).join(", ")}`:""}</p></article>`).join(""):'<div class="empty">Nenhum site no seu acesso ainda.</div>';
}
function centralSelectedIds(){return [...document.querySelectorAll("[data-central-site]:checked")].map(el=>el.dataset.centralSite)}
async function centralDownloadCsv(path,filename){
 try{
  const r=await fetch(path,{cache:"no-store"});
  if(!r.ok){const d=await r.json().catch(()=>({}));throw new Error(d.error||"Não foi possível gerar o CSV.")}
  const relational=r.headers.get("x-radar-backup-relational");const blob=await r.blob();const url=URL.createObjectURL(blob);
  const a=document.createElement("a");a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),4000);
 }catch(e){alert(e.message||"Falha ao baixar o CSV.")}
}
async function centralBatch(action){
 const ids=centralSelectedIds();
 if(!ids.length){alert("Marque pelo menos um site na lista da central.");return}
 const labels={republish:"Republicar", "verify-domains":"Verificar os domínios de",export:"Exportar"};
 if(!confirm(`${labels[action]} ${ids.length} site(s) selecionado(s)?`))return;
 try{
  const r=await fetch("/api/admin/central/batch",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,ids,confirm:true,from:$("centralFrom")?.value||undefined,to:$("centralTo")?.value||undefined,days:Number($("centralDays")?.value||30)})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok&&!d.results)throw new Error(d.error||"O servidor não confirmou o lote.");
  const ok=(d.results||[]).filter(x=>x.ok).length;
  const failures=(d.results||[]).filter(x=>!x.ok).map(x=>`• ${x.id}: ${x.error}`).join("\n");
  alert(`Lote concluído: ${ok}/${ids.length} site(s).${failures?"\n\nNão concluídos:\n"+failures:""}`);
  if(action==="export"&&d.csv){
   const blob=new Blob([d.csv],{type:"text/csv;charset=utf-8"});const url=URL.createObjectURL(blob);
   const a=document.createElement("a");a.href=url;a.download="radar-sites-selecionados.csv";document.body.appendChild(a);a.click();a.remove();
   setTimeout(()=>URL.revokeObjectURL(url),4000);
  }
  loadCentral();if(typeof loadPublishingPanel==="function")loadPublishingPanel();
 }catch(e){alert(e.message||"Falha no lote.")}
}
async function loadCentralUsers(){
 try{
  const r=await fetch("/api/admin/users",{cache:"no-store"});const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível listar usuários.");
  centralUsersData=d;
  $("centralUserSites").innerHTML=(d.sites||[]).map(site=>`<label><input type="checkbox" data-central-user-site="${esc(site.id)}"> ${esc(site.name)}</label>`).join(" ")||'<p class="hint">Nenhum site cadastrado ainda.</p>';
  $("centralLegacyToggle").textContent=d.legacySecretEnabled?"Desativar segredo administrativo":"Reativar segredo administrativo";
  $("centralUsers").innerHTML=(d.users||[]).length?d.users.map(u=>`<article class="platform"><div><h3>${esc(u.name||u.username)}</h3><span class="chip">${esc(u.roleLabel)}</span> <span class="chip">${u.active?"Ativo":"Desativado"}</span></div><p>${esc(u.username)} · ${u.siteAccess==="all"?"todos os sites":u.siteAccess==="selected"?u.siteIds.length+" site(s) permitido(s)":"nenhum site associado"}${u.lastLoginAt?" · último login "+esc(fmtDateTime(u.lastLoginAt)):" · nunca entrou"}</p><div class="links plat-actions"><button type="button" data-central-user-toggle="${esc(u.id)}" data-active="${u.active?"true":"false"}">${u.active?"Desativar":"Reativar"}</button><button type="button" data-central-user-reset="${esc(u.id)}">Redefinir senha</button><button type="button" data-central-user-delete="${esc(u.id)}" class="danger">Apagar</button></div></article>`).join(""):'<div class="empty">Nenhum usuário cadastrado ainda. Crie o primeiro usuário dono acima, teste o login dele e só depois desative o segredo administrativo.</div>';
 }catch(e){$("centralUsersStatus").textContent=e.message||"Falha ao listar usuários."}
}
async function loadCentralAudit(){
 try{
  const r=await fetch("/api/admin/audit?limit=50",{cache:"no-store"});const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível carregar a auditoria.");
  $("centralAudit").innerHTML=(d.entries||[]).length?d.entries.map(e=>`<article class="platform"><p><b>${esc(e.action)}</b> · ${esc(e.username)}${e.role?" ("+esc(e.role)+")":""} · ${esc(fmtDateTime(e.at))}${e.siteId?" · site "+esc(e.siteId):""}${e.detail?"<br>"+esc(e.detail):""}</p></article>`).join(""):'<div class="empty">Nenhuma ação registrada ainda.</div>';
 }catch(e){$("centralAudit").innerHTML=`<p class="hint">${esc(e.message||e)}</p>`}
}
$("centralRefresh")?.addEventListener("click",loadCentral);
$("centralDays")?.addEventListener("change",()=>{if($("centralFrom"))$("centralFrom").value="";if($("centralTo"))$("centralTo").value="";loadCentral()});
$("centralCsvSales")?.addEventListener("click",()=>centralDownloadCsv("/api/admin/reports/sales.csv?"+centralPeriodQuery(),"radar-vendas.csv"));
$("centralCsvSites")?.addEventListener("click",()=>centralDownloadCsv("/api/admin/reports/sites.csv?"+centralPeriodQuery(),"radar-sites.csv"));
$("centralBatchRepublish")?.addEventListener("click",()=>centralBatch("republish"));
$("centralBatchVerify")?.addEventListener("click",()=>centralBatch("verify-domains"));
$("centralBatchExport")?.addEventListener("click",()=>centralBatch("export"));
$("centralAuditRefresh")?.addEventListener("click",loadCentralAudit);
$("centralLogout")?.addEventListener("click",async()=>{
 if(!confirm("Sair do painel? Você precisará entrar de novo."))return;
 await fetch("/api/auth/logout",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).catch(()=>{});
 location.reload();
});
$("centralChangePassword")?.addEventListener("click",async()=>{
 if(centralMe?.auth?.kind!=="user"){alert("Você entrou pelo segredo administrativo. Para trocar senha de usuário, entre com seu usuário. O segredo se troca no Render (ADMIN_PANEL_SECRET).");return}
 const asked=await new Promise(resolve=>{
  const dialog=document.createElement("dialog");
  dialog.style.cssText="width:min(92vw,380px);max-width:calc(100vw - 24px);box-sizing:border-box;padding:20px";
    dialog.innerHTML=`<form method="dialog" style="min-width:0;width:100%;box-sizing:border-box"><h2 style="margin-top:0">Trocar minha senha</h2><label style="display:block;margin:10px 0">Senha atual<input id="centralPwCurrent" type="password" autocomplete="current-password" style="width:100%;padding:10px;margin-top:4px"></label><label style="display:block;margin:10px 0">Nova senha (mínimo 10 caracteres, com letras e números)<input id="centralPwNext" type="password" autocomplete="new-password" style="width:100%;padding:10px;margin-top:4px"></label><div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px"><button type="button" id="centralPwCancel">Cancelar</button><button type="submit">Trocar senha</button></div></form>`;
  document.body.appendChild(dialog);
  const finish=v=>{dialog.close();dialog.remove();resolve(v)};
  dialog.querySelector("#centralPwCancel").addEventListener("click",()=>finish(null));
  dialog.addEventListener("cancel",()=>finish(null));
  dialog.querySelector("form").addEventListener("submit",e=>{e.preventDefault();finish({current:dialog.querySelector("#centralPwCurrent").value,next:dialog.querySelector("#centralPwNext").value})});
  if(typeof dialog.showModal==="function")dialog.showModal();else dialog.setAttribute("open","");
 });
 if(!asked||!asked.current||!asked.next)return;
 const current=asked.current,next=asked.next;
 const r=await fetch("/api/auth/change-password",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({currentPassword:current,newPassword:next})});
 const d=await r.json().catch(()=>({}));
 alert(d.message||d.error||"Senha trocada.");
 if(r.ok)location.reload();
});
$("centralUserCreate")?.addEventListener("click",async()=>{
 const role=$("centralUserRole").value;
 const siteAccess=role==="dono"||$("centralUserScope").value==="all"?"all":"selected";
 const siteIds=siteAccess==="all"?null:[...document.querySelectorAll("[data-central-user-site]:checked")].map(el=>el.dataset.centralUserSite);
 if(siteAccess==="selected"&&!siteIds.length){alert("Marque pelo menos um site permitido ou escolha “Todos os sites”.");return}
 const body={username:$("centralUserUsername").value.trim(),name:$("centralUserName").value.trim(),role,password:$("centralUserPassword").value,siteAccess,siteIds};
 const r=await fetch("/api/admin/users",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
 const d=await r.json().catch(()=>({}));
 if(!r.ok||!d.ok){$("centralUsersStatus").textContent=d.error||"Não foi possível criar o usuário.";return}
 $("centralUserPassword").value="";$("centralUserUsername").value="";$("centralUserName").value="";
 $("centralUsersStatus").textContent=`Usuário ${d.user.username} criado como ${d.user.roleLabel}. Passe a senha inicial para a pessoa por um canal seguro e peça para trocar no primeiro acesso.`;
 loadCentralUsers();loadCentralAudit();
});
$("centralUsers")?.addEventListener("click",async e=>{
 const toggle=e.target.closest("[data-central-user-toggle]"),reset=e.target.closest("[data-central-user-reset]"),del=e.target.closest("[data-central-user-delete]");
 try{
  if(toggle){
   const active=toggle.dataset.active!=="true";
   if(!confirm(active?"Reativar este usuário?":"Desativar este usuário? As sessões dele são encerradas na hora."))return;
   const r=await fetch("/api/admin/users/"+encodeURIComponent(toggle.dataset.centralUserToggle),{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({active})});
   const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||"Falha ao atualizar usuário.");
  }else if(reset){
   const password=prompt("Nova senha deste usuário (mínimo 10 caracteres, com letras e números). As sessões dele serão encerradas:");
   if(!password)return;
   const r=await fetch("/api/admin/users/"+encodeURIComponent(reset.dataset.centralUserReset)+"/reset-password",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password})});
   const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||"Falha ao redefinir senha.");
   alert(d.message||"Senha redefinida.");
  }else if(del){
   if(!confirm("Apagar este usuário de vez? Para só bloquear o acesso, use Desativar."))return;
   const r=await fetch("/api/admin/users/"+encodeURIComponent(del.dataset.centralUserDelete),{method:"DELETE"});
   const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||"Falha ao apagar usuário.");
  }else return;
  loadCentralUsers();loadCentralAudit();
 }catch(err){$("centralUsersStatus").textContent=err.message||"Falha na ação."}
});
$("centralLegacyToggle")?.addEventListener("click",async()=>{
 const enabled=centralUsersData?.legacySecretEnabled;
 const body=enabled?{legacySecretEnabled:false,confirm:"DESATIVAR"}:{legacySecretEnabled:true};
 if(enabled&&!confirm("Desativar o segredo administrativo? A partir daí, só usuários cadastrados entram. Confirme que você já criou um usuário dono e testou o login dele."))return;
 const r=await fetch("/api/admin/auth-settings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
 const d=await r.json().catch(()=>({}));
 $("centralUsersStatus").textContent=d.message||d.error||"Configuração salva.";
 loadCentralUsers();loadCentralAudit();
});

/* ---------- V21.20.1: Backup e segurança (só dono) ---------- */
let centralBackupText=null,centralBackupPreviewOk=false;
const backupCountsText=c=>c?`${c.platforms||0} site(s) · ${c.publishedSites||0} publicado(s) · ${c.orders||0} pedido(s) · ${c.reservations||0} reserva(s) · ${c.leads||0} lead(s) · ${c.users||0} usuário(s)`+(c.relational?` · agenda: ${c.relational.radar_reservations||0} reserva(s)/${c.relational.radar_booking_slots||0} horário(s)/${c.relational.radar_booking_tables||0} mesa(s)/${c.relational.radar_inventory_movements||0} movimentação(ões) (${c.relationalStatus||"?"})`:""):"";
const relationalStatusText=st=>st==="complete"?"agenda completa ✅":st==="partial"?"⚠️ agenda PARCIAL":st==="unavailable"?"⚠️ agenda fora do backup":st==="absent-v1"?"agenda não incluída (backup antigo)":"";
async function loadBackupPanel(){
 const wrap=$("centralBackupWrap");if(!wrap)return;
 try{
  const r=await fetch("/api/admin/backup/status",{cache:"no-store"});const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível carregar o status do backup.");
  const m=d.meta||{},snap=d.snapshots||{};
  const alertEl=$("centralBackupAlert");
  if(alertEl){const days=m.lastExportAt?Math.floor((Date.now()-new Date(m.lastExportAt).getTime())/86400000):null;
   const health=d.health||{};const snapAgeHours=health.snapshotAgeHours??(m.lastSnapshotAt?Math.round((Date.now()-new Date(m.lastSnapshotAt).getTime())/360000)/10:null);
   const snapStale=health.snapshotStale??(snapAgeHours===null||snapAgeHours>24);
   const alerts=[];
   if(snapStale)alerts.push(snapAgeHours===null?"⚠️ Nenhum snapshot automático ainda. Crie um agora em “Backup e segurança” abaixo.":`⚠️ Snapshot automático atrasado: último há ${String(snapAgeHours).replace(".",",")}h (${fmtDateTime(m.lastSnapshotAt)}). Ele se recupera sozinho ao acordar; se continuar atrasado, crie um snapshot agora abaixo.`);
   if(m.lastExportRelationalStatus&&m.lastExportRelationalStatus!=="complete")alerts.push(`⚠️ O último backup baixado saiu sem a agenda completa (${m.lastExportRelationalStatus}). Baixe um novo em “Backup e segurança” e confira o aviso.`);
   if(m.lastSnapshotRelationalStatus&&m.lastSnapshotRelationalStatus!=="complete")alerts.push(`⚠️ O último snapshot saiu sem a agenda completa (${m.lastSnapshotRelationalStatus}).`);
   if(!m.lastExportAt)alerts.push("⚠️ Você ainda não baixou nenhum backup. Baixe o primeiro em “Backup e segurança” abaixo e guarde fora do Supabase — é a cópia que salva se o projeto for apagado.");
   else if(health.exportStale??(days>=7))alerts.push(days>=7?`⚠️ Último backup baixado há ${days} dia(s) (${fmtDateTime(m.lastExportAt)}). Baixe um novo em “Backup e segurança” e guarde fora do Supabase.`:"⚠️ A data do último backup baixado está inválida/no futuro. Baixe um novo em “Backup e segurança” e guarde fora do Supabase.");
   alertEl.hidden=!alerts.length;alertEl.textContent=alerts.join(" ");}
  $("centralBackupStatus").textContent=
   `Agora: ${backupCountsText(d.counts)}. Tamanho do estado: ${d.stateBytes>=1048576?(d.stateBytes/1048576).toFixed(1).replace(".",",")+" MB":Math.max(1,Math.round((d.stateBytes||0)/1024))+" KB"}${d.stateBytes>=20*1048576?" ⚠️ Estado grande: considere arquivar pedidos/leads antigos — o Radar regrava o estado inteiro a cada alteração.":d.stateBytes>=5*1048576?" (crescendo: acompanhe; retenções automáticas já limitam histórico/auditoria)":""}. `+
   (snap.available?`Snapshots ativos (${snap.mode==="supabase"?"tabela no Supabase":"arquivos locais"}, retenção de ${snap.retention}). `:`⚠️ Snapshots automáticos indisponíveis: ${snap.reason||""} `)+
   (m.lastSnapshotAt?`Último snapshot: ${fmtDateTime(m.lastSnapshotAt)} (${m.lastSnapshotKind||""}). `:"Nenhum snapshot ainda. ")+
   (m.lastSnapshotStatus==="erro"&&m.lastSnapshotError?`⚠️ Última tentativa de snapshot falhou: ${m.lastSnapshotError} `:"")+
   (m.lastExportAt?`Último backup baixado: ${fmtDateTime(m.lastExportAt)}${m.lastExportRelationalStatus?" ("+relationalStatusText(m.lastExportRelationalStatus)+")":""}.`:"Você ainda não baixou um backup — baixe o primeiro e guarde fora do Supabase.");
  const rs=await fetch("/api/admin/backup/snapshots",{cache:"no-store"});const sd=await rs.json().catch(()=>({}));
  if(rs.ok&&sd.ok){
   $("centralSnapshots").innerHTML=(sd.snapshots||[]).length?sd.snapshots.map(sn=>`<article class="platform"><div><h3>${esc(fmtDateTime(sn.createdAt))}</h3><span class="chip">${esc(sn.kind)}</span> <span class="chip">${esc(sn.radarVersion||"")}</span></div><p>${esc(backupCountsText(sn.counts))}${sn.relational?.status?"<br>"+esc(relationalStatusText(sn.relational.status)):""}<br>Tamanho do estado: ${esc(Math.max(1,Math.round((sn.stateBytes||0)/1024)))} KB${sn.createdBy?" · por "+esc(sn.createdBy):""}</p><div class="links plat-actions"><button type="button" data-snapshot-restore="${esc(sn.id)}">Restaurar</button><button type="button" data-snapshot-download="${esc(sn.id)}">Baixar</button><button type="button" data-snapshot-delete="${esc(sn.id)}" class="danger">Apagar</button></div></article>`).join(""):'<div class="empty">Nenhum snapshot guardado ainda. Crie um agora ou aguarde o snapshot diário.</div>';
  }else{
   $("centralSnapshots").innerHTML=`<p class="hint">⚠️ ${esc(sd.error||"Snapshots indisponíveis no momento.")}</p>`;
  }
 }catch(e){$("centralBackupStatus").textContent="Não foi possível carregar o backup agora: "+(e.message||e)}
 try{
  const r=await fetch("/api/auth/recovery-codes/status",{cache:"no-store"});const d=await r.json().catch(()=>({}));
  if(r.ok&&d.ok)$("centralRecoveryStatus").textContent=d.total?`Você tem ${d.remaining} de ${d.total} código(s) de recuperação válido(s)${d.generatedAt?", gerados em "+fmtDateTime(d.generatedAt):""}.`:"Você ainda não gerou códigos de recuperação. Gere e guarde fora do Radar.";
  else $("centralRecoveryStatus").textContent=d.error||"";
 }catch{}
}
async function backupDownload(path,body,filename){
 const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
 if(!r.ok){const d=await r.json().catch(()=>({}));throw new Error(d.error||"O servidor não gerou o arquivo de backup.")}
 const blob=await r.blob();const url=URL.createObjectURL(blob);
 const a=document.createElement("a");a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(url),4000);
 return relational;
}
$("centralBackupExport")?.addEventListener("click",async()=>{
 const password=$("centralBackupPassword").value;
 if(!password||password.length<10){alert("Defina uma senha de pelo menos 10 caracteres para o backup. Guarde-a separada do arquivo.");return}
 try{const rel=await backupDownload("/api/admin/backup/export",{password},"radar-backup.json");$("centralBackupPassword").value="";alert(rel==="complete"?"Backup criptografado baixado, com a agenda completa. Guarde o arquivo em local seguro e a senha em outro lugar.":`⚠️ Backup baixado, mas a agenda NÃO saiu completa (${rel||"desconhecido"}). Guarde o arquivo mesmo assim e confira o status em “Backup e segurança”.`);loadBackupPanel();loadCentralAudit()}
 catch(e){alert(e.message||"Falha ao baixar o backup.")}
});
$("centralBackupExportPlain")?.addEventListener("click",async()=>{
 const typed=prompt("ATENÇÃO: backup SEM senha pode ser lido por qualquer pessoa com o arquivo (dados de clientes, leads e hashes de senha). Digite SEM SENHA para confirmar:");
 if(typed!=="SEM SENHA")return;
 try{await backupDownload("/api/admin/backup/export",{confirmUnencrypted:"SEM SENHA"},"radar-backup-sem-senha.json");alert("Backup sem senha baixado. Guarde em local muito seguro e apague cópias desnecessárias.");loadBackupPanel();loadCentralAudit()}
 catch(e){alert(e.message||"Falha ao baixar o backup.")}
});
$("centralSnapshotCreate")?.addEventListener("click",async()=>{
 try{
  const r=await fetch("/api/admin/backup/snapshots",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível criar o snapshot.");
  alert("Snapshot criado.");loadBackupPanel();loadCentralAudit();
 }catch(e){alert(e.message||"Falha ao criar snapshot.");loadBackupPanel()}
});
$("centralBackupFile")?.addEventListener("change",async e=>{
 const file=e.target.files?.[0];centralBackupPreviewOk=false;$("centralBackupRestoreBtn").hidden=true;
 centralBackupText=file?await file.text():null;
 $("centralBackupPreview").innerHTML=file?`<p class="hint">Arquivo selecionado: ${esc(file.name)} (${Math.max(1,Math.round(file.size/1024))} KB). Clique em “Ver prévia do backup”.</p>`:"";
});
$("centralBackupPreviewBtn")?.addEventListener("click",async()=>{
 if(!centralBackupText){alert("Selecione primeiro o arquivo de backup.");return}
 try{
  const r=await fetch("/api/admin/backup/preview",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({backup:centralBackupText,password:$("centralBackupRestorePassword").value||undefined})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível ler este backup.");
  centralBackupPreviewOk=true;$("centralBackupRestoreBtn").hidden=false;
  // Prévia só com texto escapado: nada do arquivo importado vira HTML.
  $("centralBackupPreview").innerHTML=`<article class="platform"><div><h3>Prévia do backup</h3><span class="chip">${d.backup.encrypted?"🔒 Criptografado":"⚠️ Sem senha"}</span></div><p>Gerado em <b>${esc(fmtDateTime(d.backup.createdAt))}</b> pelo Radar <b>${esc(d.backup.radarVersion)}</b>.<br>Contém: ${esc(backupCountsText(d.backup.counts))}.<br>Estado atual: ${esc(backupCountsText(d.current.counts))}.</p><p>${(d.warnings||[]).map(w=>esc(w)).join("<br>")}</p></article>`;
 }catch(e){centralBackupPreviewOk=false;$("centralBackupRestoreBtn").hidden=true;alert(e.message||"Backup inválido.")}
});
$("centralBackupRestoreBtn")?.addEventListener("click",async()=>{
 if(!centralBackupText||!centralBackupPreviewOk){alert("Veja a prévia do backup antes de restaurar.");return}
 const typed=prompt("Restaurar substitui TODO o estado atual e encerra todas as sessões. Um snapshot do estado atual será criado antes, para desfazer. Digite RESTAURAR para confirmar:");
 if(typed!=="RESTAURAR")return;
 const send=confirmWithoutSnapshot=>fetch("/api/admin/backup/restore",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({backup:centralBackupText,password:$("centralBackupRestorePassword").value||undefined,confirm:"RESTAURAR",confirmWithoutSnapshot})});
 try{
  let r=await send(false);let d=await r.json().catch(()=>({}));
  if(r.status===409&&d.canConfirmWithoutSnapshot){
   if(!confirm(d.error+"\n\nRestaurar mesmo assim, SEM snapshot para desfazer?"))return;
   r=await send(true);d=await r.json().catch(()=>({}));
  }
  if(!r.ok||!d.ok)throw new Error(d.error||"A restauração não foi concluída.");
  alert(d.message||"Backup restaurado. Entre novamente.");location.reload();
 }catch(e){alert(e.message||"Falha na restauração. Nada foi alterado se o servidor recusou.")}
});
$("centralSnapshots")?.addEventListener("click",async e=>{
 const restore=e.target.closest("[data-snapshot-restore]"),download=e.target.closest("[data-snapshot-download]"),del=e.target.closest("[data-snapshot-delete]");
 try{
  if(restore){
   const typed=prompt("Restaurar este snapshot substitui TODO o estado atual e encerra as sessões. Um snapshot do estado atual será criado antes. Digite RESTAURAR:");
   if(typed!=="RESTAURAR")return;
   const send=confirmWithoutSnapshot=>fetch("/api/admin/backup/snapshots/"+encodeURIComponent(restore.dataset.snapshotRestore)+"/restore",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirm:"RESTAURAR",confirmWithoutSnapshot})});
   let r=await send(false);let d=await r.json().catch(()=>({}));
   if(r.status===409&&d.canConfirmWithoutSnapshot){if(!confirm(d.error+"\n\nRestaurar mesmo assim, SEM snapshot para desfazer?"))return;r=await send(true);d=await r.json().catch(()=>({}));}
   if(!r.ok||!d.ok)throw new Error(d.error||"A restauração não foi concluída.");
   alert(d.message||"Snapshot restaurado. Entre novamente.");location.reload();
  }else if(download){
   const password=prompt("Senha para criptografar o arquivo baixado (mín. 10 caracteres). Deixe vazio só se for baixar SEM senha:");
   if(password===null)return;
   if(password){if(password.length<10){alert("A senha precisa ter pelo menos 10 caracteres.");return}await backupDownload("/api/admin/backup/snapshots/"+encodeURIComponent(download.dataset.snapshotDownload)+"/download",{password},"radar-snapshot.json");}
   else{
    const typed=prompt("ATENÇÃO: baixar SEM senha expõe os dados a quem tiver o arquivo. Digite SEM SENHA para confirmar:");
    if(typed!=="SEM SENHA")return;
    await backupDownload("/api/admin/backup/snapshots/"+encodeURIComponent(download.dataset.snapshotDownload)+"/download",{confirmUnencrypted:"SEM SENHA"},"radar-snapshot-sem-senha.json");
   }
   loadCentralAudit();
  }else if(del){
   if(!confirm("Apagar este snapshot de vez? Ele deixa de servir para desfazer uma restauração."))return;
   const r=await fetch("/api/admin/backup/snapshots/"+encodeURIComponent(del.dataset.snapshotDelete),{method:"DELETE"});
   const d=await r.json().catch(()=>({}));if(!r.ok||!d.ok)throw new Error(d.error||"Falha ao apagar o snapshot.");
   loadBackupPanel();loadCentralAudit();
  }
 }catch(err){alert(err.message||"Falha na ação do snapshot.")}
});
$("centralRecoveryGenerate")?.addEventListener("click",async()=>{
 if(!confirm("Gerar novos códigos de recuperação? Os códigos anteriores param de funcionar na hora. Guarde os novos fora do Radar."))return;
 try{
  const r=await fetch("/api/auth/recovery-codes",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível gerar os códigos.");
  // textContent: código nunca vira HTML; mostrado uma única vez.
  $("centralRecoveryCodes").textContent=(d.codes||[]).join("\n")+"\n\n"+(d.warning||"");
  loadBackupPanel();loadCentralAudit();
 }catch(e){alert(e.message||"Falha ao gerar códigos.")}
});
