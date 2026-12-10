// Read-only renderer. The socket is used for broadcasts and has no send path.
(() => {
  const params = new URLSearchParams(location.search);
  const theme = params.get("theme") === "dark" ? "dark" : "light";
  const office = new Office(document.getElementById("office"), document.getElementById("labels"));
  office.readOnly = true;
  office.smoothTheme = theme;
  document.documentElement.dataset.theme = theme;
  office.setRenderStyle("smooth");
  office.start();
  let id = params.get("office");
  let delay = 1000;
  let employees = [];
  function onMessage(msg) {
    if (msg.type === "init" || msg.type === "offices") {
      const initial = id ? msg.offices.find(o => o.id === id) : msg.offices[0];
      if (!initial) { office.setOffline(true); return; }
      id = initial.id;
      office.setTheme(initial.theme ?? "default");
      if (msg.type === "init") {
        office.setLayoutDoc(initial.layout);
        office.setVisualBoard(initial.board);
        office.setProgress(initial.progress?.level ?? 0);
      }
      employees = initial.employees;
      office.setEmployees(employees);
      office.draw(performance.now());
      office.canvas.dataset.ready = "true";
    } else if (msg.office === id) {
      if (msg.type === "roster") {
        const before = new Set(employees.map(e => e.id));
        employees = msg.employees;
        office.setEmployees(employees, new Set(employees.map(e => e.id).filter(id => !before.has(id))));
      } else if (msg.type === "status") {
        const employee = employees.find(e => e.id === msg.id);
        if (employee) employee.status = msg.status;
        office.setStatus(msg.id, msg.status, msg.reason);
      } else if (msg.type === "board") office.setVisualBoard(msg.board);
      else if (msg.type === "layout") office.applyLayout(msg.layout);
      else if (msg.type === "activity") window.POSmooth.effect(office, msg.event);
      else if (msg.type === "result" && msg.model) office.setVisualEmployee(msg.id, { model: msg.model });
      else if (msg.type === "usage") office.setVisualEmployee(msg.id, { task: msg.task });
    }
  }
  function connect() {
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`);
    ws.onopen = () => { delay = 1000; office.setOffline(false); };
    ws.onmessage = e => onMessage(JSON.parse(e.data));
    ws.onclose = () => { office.setOffline(true); setTimeout(connect, delay); delay = Math.min(30000, delay * 2); };
  }
  connect();
})();
