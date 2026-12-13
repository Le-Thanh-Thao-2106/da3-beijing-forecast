(()=>{
 const spot=document.getElementById('lt-menu');if(!spot)return;
 const root=spot.attachShadow({mode:'open'});
 const css=document.createElement('link');css.rel='stylesheet';css.href=new URL('./launcher.css',document.currentScript.src).href;
 const toggle=document.createElement('button'),panel=document.createElement('div');panel.id='lt-apps';panel.popover='auto';toggle.popoverTargetElement=panel;
 toggle.title='Chuyển ứng dụng';toggle.setAttribute('aria-label',toggle.title);toggle.innerHTML='<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">'+Array.from({length:9},(_,i)=>'<circle cx="'+(5+i%3*7)+'" cy="'+(5+Math.floor(i/3)*7)+'" r="2"/>').join('')+'</svg>';
 root.append(css,toggle,panel);
 const sso='https://thanhthao-identity-sso.onrender.com';
 const apps=[
 ['Iris-SVM','https://iris-svm-final-1.onrender.com/','M12 16C1 4 12 0 12 4C14 0 23 6 12 16M12 16C-3 20 0 5 8 11M12 16C27 20 24 5 16 11M12 16V23'],
 ['BreastCare','https://breast-cancer-da2.onrender.com/','M4 19L14 6Q12 2 10 6L20 19L17 22L7 9Q6 1 12 2Q18 1 17 9L7 22Z'],
 ['PM2.5','https://da3-beijing-forecast.onrender.com/','M6 15A5 5 0 1 1 7 5A7 7 0 0 1 20 9A3 3 0 0 1 18 15ZM8 19H9M12 21H13M16 19H17'],
 ['MovieMatch','https://moviematch-da4.onrender.com/','M2 4H22V20H2ZM10 8L16 12L10 16ZM5 4V20M19 4V20'],
 ['Identity Center',sso,'M12 2L21 6Q21 19 12 22Q3 19 3 6ZM8 12L11 15L16 9'],
 ['Portfolio','https://thanh-thao-portfolio.onrender.com/','M3 4V20H10M10 4H22M16 4V20']];
 function draw(){
 panel.innerHTML='<strong>Ứng dụng của bạn</strong><section></section>';const grid=panel.querySelector('section');
 for(const [name,url,path] of apps){const a=document.createElement('a');a.href=url;a.innerHTML='<svg viewBox="0 0 24 24"><path d="'+path+'"/></svg>';a.append(name);grid.append(a)}
 if(window.ltOwner===true){
  for(const [title,url] of [['Quản trị SSO',sso+'/admin'],['Quản trị Portfolio','https://thanh-thao-studio.onrender.com/admin']]){
   const a=document.createElement('a');a.href=url;a.textContent=title+' ↗';panel.append(a)
  }
 }
 }
 draw();window.addEventListener('lt-role',draw);
 panel.addEventListener('beforetoggle',e=>{if(e.newState==='open')draw()});
})();