import { lazy, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { Authenticated, Refine, type NotificationProvider } from "@refinedev/core";
import routerProvider from "@refinedev/react-router";
import { toast } from "sonner";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { authProvider, dataProvider, accessControlProvider } from "./providers";
import { AccessGate, AdminShell, labels } from "./shell";
import { Toaster } from "./components/ui/sonner";
import { TooltipProvider } from "./components/ui/tooltip";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./style.css";
import "./filing-layout.css";

const Overview = lazy(() => import("./overview").then(module => ({ default: module.Overview })));
const Operations = lazy(() => import("./operations").then(module => ({ default: module.Operations })));
const Accounts = lazy(() => import("./records").then(module => ({ default: module.Accounts })));
const Records = lazy(() => import("./records").then(module => ({ default: module.Records })));
const Incidents = lazy(() => import("./incidents").then(module => ({ default: module.Incidents })));
const Roles = lazy(() => import("./roles").then(module => ({ default: module.Roles })));
function PageMetadata() {
  const { pathname, search } = useLocation();
  useEffect(() => {
    const route = pathname.split("/")[1] || "overview";
    const label = route === "accounts" && new URLSearchParams(search).get("scope") === "runtime" ? "Runtime 账户"
      : route === "access" ? "访问验证" : labels[route] || "运行概览";
    document.title = `${label} · Zioon Admin`;
  }, [pathname, search]);
  return null;
}
const notificationProvider: NotificationProvider = {
  open: ({ key, type, message, description }) => {
    const options = { id: key, description };
    if (type === "error") toast.error(message, options);
    else if (type === "success") toast.success(message, options);
    else toast.loading(message, options);
  },
  close: key => toast.dismiss(key),
};
function Application() {
  return <Refine authProvider={authProvider} dataProvider={dataProvider} routerProvider={routerProvider}
    accessControlProvider={accessControlProvider} notificationProvider={notificationProvider}
    resources={["account-directory", "accounts", "workspaces", "runs", "roles", "incidents", "audit"].map(name => ({ name, list: `/${name}` }))}
    options={{ disableTelemetry: true, syncWithLocation: true, reactQuery: { clientConfig: {
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true } }
    } } }}>
    <Routes>
      <Route path="/access" element={<AccessGate/>}/>
      <Route element={<Authenticated key="admin" fallback={<AccessGate/>} loading={<AccessGate checking/>}><AdminShell/></Authenticated>}>
        <Route index element={<Navigate to="/overview" replace/>}/>
        <Route path="/overview" element={<Overview/>}/>
        <Route path="/operations" element={<Operations/>}/>
        <Route path="/accounts" element={<Accounts/>}/>
        <Route path="/account-directory" element={<Navigate to="/accounts" replace/>}/>
        <Route path="/workspaces" element={<Records key="workspaces" resource="workspaces"/>}/>
        <Route path="/runs" element={<Records key="runs" resource="runs"/>}/>
        <Route path="/roles" element={<Roles/>}/>
        <Route path="/incidents" element={<Incidents/>}/>
        <Route path="/audit" element={<Records key="audit" resource="audit"/>}/>
        <Route path="*" element={<Navigate to="/overview" replace/>}/>
      </Route>
    </Routes>
  </Refine>;
}
export function App() {
  return <TooltipProvider><BrowserRouter><PageMetadata/><Application/></BrowserRouter>
    <Toaster theme="light" position="bottom-right" closeButton richColors/></TooltipProvider>;
}
const host = document.getElementById("root");
if (host) createRoot(host).render(<App/>);
