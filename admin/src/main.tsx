import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@fontsource/ibm-plex-sans-arabic/400.css";
import "@fontsource/ibm-plex-sans-arabic/500.css";
import "@fontsource/ibm-plex-sans-arabic/600.css";
import "./styles/tokens.css";
import "./styles/app.css";
import "../../web/render/smooth/poses.js";
import "../../web/render/smooth/people.js";
import Shell from "./components/Shell";
import { useLive } from "./api/live";
import Home from "./pages/Home";
import Approvals from "./pages/Approvals";
import Schedules from "./pages/Schedules";
import Team from "./pages/Team";
import Employee from "./pages/Employee";
import Skills from "./pages/Skills";
import SkillEditor from "./pages/SkillEditor";
import Tools from "./pages/Tools";
import Quality from "./pages/Quality";
import Clients, { ClientPage } from "./pages/Clients";

document.documentElement.dataset.theme = localStorage.getItem("po.admin.theme") === "dark" ? "dark" : "light";
const query = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5000 } } });

function Dashboard() {
  const online = useLive();
  return <BrowserRouter basename="/admin"><Routes>
    <Route element={<Shell online={online} />}>
      <Route index element={<Home />} />
      <Route path="approvals" element={<Approvals />} />
      <Route path="team" element={<Team />} />
      <Route path="team/:id" element={<Employee />} />
      <Route path="skills" element={<Skills />} />
      <Route path="skills/new" element={<SkillEditor />} />
      <Route path="skills/:id" element={<SkillEditor />} />
      <Route path="tools" element={<Tools />} />
      <Route path="schedules" element={<Schedules />} />
      <Route path="quality" element={<Quality />} />
      <Route path="clients" element={<Clients />} />
      <Route path="clients/:id" element={<ClientPage />} />
      <Route path="*" element={<p>الصفحة دي مش موجودة. <Link to="/">ارجع للرئيسية</Link></p>} />
    </Route>
  </Routes></BrowserRouter>;
}
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={query}><Dashboard /></QueryClientProvider>);
