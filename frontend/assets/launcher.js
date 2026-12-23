// Shared launcher. Each application serves its own assets and theme.
(() => {
  const host = document.getElementById('lt-menu');
  if (!host || host.shadowRoot) return;
  const here = 'da3';
  const sso = 'https://thanhthao-identity-sso.onrender.com';
  const apps = [
    ['da1', 'Iris-SVM', 'https://iris-svm-final-1.onrender.com/', 'M12 21v-7M12 15C5 15 3 11 3 6c2.6 0 5 1 6 2M12 15C19 15 21 11 21 6c-2.6 0-5 1-6 2M12 15Q5 8 12 2Q19 8 12 15M5 17q3 0 7 4M19 17q-3 0-7 4'],
    ['da2', 'BreastCare', 'https://breast-cancer-da2.onrender.com/', 'M7 8Q7 1 12 2Q17 1 17 8L7 22L4 19L14 6Q12 4 10 6L20 19L17 22Z'],
    ['da3', 'PM2.5', 'https://da3-beijing-forecast.onrender.com/', 'M6 16a4 4 0 0 1-1-8 6 6 0 0 1 11-1 4.5 4.5 0 1 1 2 9H6M8 19h.5M12 21h.5M16 19h.5'],
    ['da4', 'MovieMatch', 'https://moviematch-da4.onrender.com/', 'M2 4H22V20H2ZM6 4V20M18 4V20M2 9H6M2 15H6M18 9H22M18 15H22M10 9L14.5 12L10 15Z'],
    ['sso', 'Identity Center', sso, 'M12 2L21 6Q21 18 12 22Q3 18 3 6ZM8 12l3 3 5-6'],
    ['portfolio', 'Portfolio', 'https://thanh-thao-portfolio.onrender.com/', 'M3 7H21A1 1 0 0 1 22 8V19A1 1 0 0 1 21 20H3A1 1 0 0 1 2 19V8A1 1 0 0 1 3 7ZM8 7V4H16V7M2 11Q12 16 22 11M12 12V15']
  ];
  const root = host.attachShadow({mode:'open'});
  function add(parent, tag, attrs={}, label='') {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    el.textContent = label;
    parent.append(el);
    return el;
  }
  function icon(path, size=19) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('width',size);
    svg.setAttribute('height',size);
    svg.setAttribute('aria-hidden','true');
    const shape = document.createElementNS(svg.namespaceURI,'path');
    shape.setAttribute('d',path);
    svg.append(shape);
    return svg;
  }
  const stylesheet = new URL('./launcher.css?v=2',document.currentScript.src);
  add(root,'link',{rel:'stylesheet',href:stylesheet.href});
  const side = host.closest('.sidebar, .workspace-rail');
  host.toggleAttribute('data-side',!!side);
  const trigger = add(root,'button',{type:'button',class:'open','aria-label':'Chuyển ứng dụng',title:'Chuyển ứng dụng'});
  const grid = add(trigger,'span',{class:'dots','aria-hidden':'true'});
  for (let i=0;i<9;i++) add(grid,'i');
  if (side) {
    add(trigger,'span',{class:'label'},'Ứng dụng');
    trigger.append(icon('M9 5l7 7-7 7',17));
  }
  const panel = add(root,'nav',{id:'lt-apps',popover:'auto','aria-label':'Chuyển ứng dụng'});
  trigger.popoverTargetElement = panel;
  const title = add(panel,'header',{},'Chuyển ứng dụng');
  const close = add(title,'button',{type:'button','aria-label':'Đóng'});
  close.append(icon('M6 6l12 12M6 18L18 6'));
  close.addEventListener('click',()=>{panel.hidePopover();trigger.focus()});
  const section = add(panel,'section');
  for (const [id,name,url,path] of apps) {
    const guest = location.pathname.split('/')[1] === 'guest' || new URLSearchParams(location.search).get('view') === 'guest';
    const entry = {da1:'?view=guest', da2:'index.html?view=guest', da3:'guest', da4:'?view=guest'};
    const link = add(section,'a',{href:guest && entry[id] ? new URL(entry[id],url).href : url});
    add(link,'span').append(icon(path,25));
    link.append(name);
    if (id===here) {
      link.setAttribute('aria-current','true');
      link.append(icon('M5 12l4 4L19 6',14));
    }
  }
  function syncRole() {
    const actions = panel.querySelector('footer');
    if (window.ltOwner !== true) { actions?.remove(); return; }
    if (actions) return;
    const footer = add(panel,'footer');
    for (const [label,url,path] of [
      ['Quản trị SSO',sso+'/admin','M15 21v-2a6 6 0 0 0-12 0v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M18 11l4 2q0 5-4 7-4-2-4-7z'],
      ['Quản trị Portfolio','https://thanh-thao-studio.onrender.com/admin','M12 21H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h9M17 3l4 4L11 17l-5 1 1-5z']
    ]) add(footer,'a',{href:url}).append(icon(path),label,icon('M6 18L18 6M6 6H18V18',16));
  }
  // Keep the popover beside the rail, or below a toolbar trigger on narrow screens.
  function position() {
    if (!panel.matches(':popover-open')) return;
    const r=trigger.getBoundingClientRect(), edge=side?.getBoundingClientRect().right;
    const w=panel.offsetWidth, h=panel.offsetHeight;
    const alongside=side && edge+12+w<=innerWidth-10;
    const x=alongside ? edge+12 : r.right-w;
    const y=alongside ? r.bottom-h : (r.bottom+h+18<=innerHeight ? r.bottom+8 : r.top-h-8);
    panel.style.left=Math.max(10,Math.min(x,innerWidth-w-10))+'px';
    panel.style.top=Math.max(10,Math.min(y,innerHeight-h-10))+'px';
  }
  syncRole();
  window.addEventListener('lt-role',syncRole);
  panel.addEventListener('beforetoggle',e=>{
    if(e.newState==='open'){syncRole();requestAnimationFrame(position)}
  });
  const observer = new ResizeObserver(position);
  observer.observe(panel);
  observer.observe(trigger);
  window.addEventListener('resize',position);
  window.addEventListener('scroll',position,true);
})();
