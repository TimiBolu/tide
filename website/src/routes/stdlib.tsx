import { createFileRoute, redirect } from "@tanstack/react-router";

// The standard library's pages are part of the documentation now.
export const Route = createFileRoute("/stdlib")({
  beforeLoad: () => {
    throw redirect({ to: "/docs", hash: "std" });
  },
});
