const b = (id: string, extra = '') => `<button data-testid="${id}" ${extra}>${id}</button>`;
export const PAGE = `
  <cus-user-profile-button>me</cus-user-profile-button><button id="news" onclick="setTimeout(() => this.remove(), 700)">Okay, got it!</button>
  ${b('cph-phone-panel-launcher-icon-button', `onclick="pbody.style.display = pbody.style.display ? '' : 'none'"`)}
  <div data-testid="cph-phone-panel" id="panel"><div data-testid="cph-phone-panel-body" id="pbody" style="display:none">
    <i data-testid="cph-phone-panel-connection" data-connection="Ready">Ready</i>
    ${b('cph-phone-panel-collapse-icon-button', `onclick="pbody.style.display='none'"`)}
    <input data-testid="cph-phone-dialpad-destination" id="dest">
    <div id="call"></div></div></div>
  <div data-testid="navigation-bar-app-row"><i data-testid="navigation-bar-app-phones-chip" style="display:none">Phones</i>${b('navigation-bar-overflow-trigger', `onclick="over.innerHTML='<b data-testid=navigation-bar-overflow-item-phones>Phones</b>'"`)}</div>
  <div data-testid="patient-search-field"><input data-testid="contact-search-input" oninput="found.style.display=''"></div>
  <p id="found" style="display:none" data-testid="contact-search-result-42" onclick="side.style.display=''; setTimeout(() => { pid.textContent = '42'; }, 1200)">Maria</p>
  <csk-sidekick-panel id="side" style="display:none"><b class="patient-title">Maria</b><section cskSidekickSection="profile">
    <mat-expansion-panel-header aria-expanded="false" id="ph">Profile <i class="mat-expansion-indicator" onclick="ph.setAttribute('aria-expanded','true'); pb.style.display=''">v</i></mat-expansion-panel-header>
    <div class="mat-expansion-panel-body" id="pb" style="display:none"><div data-testid="patient-profile-div"><i data-testid="contact-id" id="pid">41</i>
      <p data-testid="cell-phone">555 <i data-testid="cmv-softphone-dial"><button onclick="document.title='dialled cell'">call</button></i></p>
      <p data-testid="home-phone">555 <i data-testid="cmv-softphone-dial"><button disabled>call</button></i></p></div></div></section></csk-sidekick-panel>
  <button class="switcher-button" onclick="over.innerHTML='<div class=app-switcher-button-dropdown><button class=app-switcher-button-dropdown-button style=display:none><span class=app-title>Phones</span></button><button class=app-switcher-button-dropdown-button><span class=app-title>Chat</span></button></div>'; if (window.phonesTile) { const t = over.querySelector('button'); t.style.display = ''; t.onclick = () => window.open('/portal?x=1', '_blank', 'noopener'); }">apps</button>
  <div id="over"></div>
  <script>
    document.onkeydown = (e) => { if (e.key === 'Escape') over.innerHTML = ''; };
    dest.addEventListener('paste', (e) => { e.preventDefault(); dest.value = e.clipboardData.getData('text/plain').replace(/\\D/g, ''); });
    const log = [];
    const inCall = () => { call.innerHTML = '<div data-testid="cph-phone-call" data-state="active"><i data-testid="cph-phone-call-name">1002</i><i data-testid="cph-phone-call-duration">0:07</i></div>'
      + '<button data-testid="cph-phone-call-mute" aria-pressed="true">m</button><button data-testid="cph-phone-call-hold" aria-pressed="false" onclick="setTimeout(() => this.setAttribute(\\'aria-pressed\\', this.getAttribute(\\'aria-pressed\\') !== \\'true\\'), 500)">h</button>'
      + '<button data-testid="cph-phone-call-transfer" onclick="tf.style.display = tf.style.display ? \\'\\' : \\'none\\'">t</button><p id="tf" style="display:none"><input data-testid="cph-phone-transfer-destination" id="to">'
      + '<button data-testid="cph-phone-transfer-blind" onclick="log.push(\\'now \\' + to.value)">n</button><button data-testid="cph-phone-transfer-consult" onclick="log.push(\\'ask \\' + to.value); setTimeout(() => put.disabled = false, 600)">a</button></p>'
      + '<button id="put" disabled data-testid="cph-phone-consult-complete" onclick="log.push(\\'put\\')">p</button><button data-testid="cph-phone-consult-cancel" onclick="log.push(\\'never\\')">x</button>'; };
    const ended = (why) => { call.innerHTML = '<div data-testid="cph-call-error-chip" data-failure="busy"><i data-testid="cph-call-error-chip-message"> The line is busy </i></div>'; panel.setAttribute('data-last-end-reason', why); };
    const pop = (match) => { over.innerHTML = '<div data-testid="cph-call-pop-call-7" data-match="' + match + '"><b>Maria</b><br><i class="cph-call-pop-number">(555) 010-0123</i><button data-testid="cph-call-pop-decline-icon-button" onclick="document.title=\\'declined\\'; over.innerHTML=\\'\\'">d</button><button data-testid="cph-call-pop-dismiss-7" onclick="document.title=\\'dismissed\\'; over.innerHTML=\\'\\'">c</button></div>'; };
    const picker = (ok) => { over.innerHTML = '<button data-testid="cph-seat-picker-verify-button">Verify</button><i id="r"></i>'; over.querySelector('button').onclick = () => { r.outerHTML = '<i data-testid="cph-seat-picker-link-' + (ok ? 'sent' : 'failed') + '">' + (ok ? 'Sent' : 'Try later') + '</i>'; }; };
  </script>`;
