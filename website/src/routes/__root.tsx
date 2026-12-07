import { HeadContent, Outlet, Scripts, createRootRoute } from "@tanstack/react-router";
import { SiteShell } from "../components/Layout";
import appCss from "../styles/app.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Tide: Zero-GC, compile-time memory-safe systems language" },
      {
        name: "description",
        content:
          "Tide is a zero-GC, compile-time memory-safe systems language targeting Odin. Explicit arenas and reclaimable pools, traits, generics, isolates, and capability-sandboxed packages.",
      },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  component: RootComponent,
});

function RootComponent() {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <SiteShell>
          <Outlet />
        </SiteShell>
        <Scripts />
      </body>
    </html>
  );
}
