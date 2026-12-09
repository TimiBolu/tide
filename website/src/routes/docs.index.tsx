import { createFileRoute, Link } from "@tanstack/react-router";
import { SECTIONS } from "../lib/docs";

export const Route = createFileRoute("/docs/")({
  head: () => ({
    meta: [
      { title: "Documentation | Tide Language" },
      {
        name: "description",
        content: "Learn Tide from the first program to isolates, then look anything up in the reference and the standard library.",
      },
    ],
  }),
  loader: () =>
    SECTIONS.map((section) => ({
      id: section.id,
      title: section.title,
      blurb: section.blurb,
      pages: section.pages.map((page) => ({ slug: page.slug, title: page.title })),
    })),
  component: DocsIndex,
});

function DocsIndex() {
  const sections = Route.useLoaderData();
  const first = sections[0]?.pages[0];
  return (
    <>
      <section className="flex flex-col gap-y-3">
        <div className="tide-eyebrow">// DOCUMENTATION</div>
        <h1 className="tide-h1">Tide Documentation</h1>
        <p>
          Three parts. The tour teaches the language in order, one idea to a chapter, and the test suite compiles
          and runs every program in it. The reference is the specification. The standard library
          lists every function of every module.
        </p>
        {first && (
          <div>
            <Link to="/docs/$section/$slug" params={{ section: "tour", slug: first.slug }} className="tide-btn">
              Start the tour
            </Link>
          </div>
        )}
      </section>

      {sections.map((section, index) => (
        <section key={section.id} id={section.id} className="flex flex-col gap-y-4">
          <div className="tide-section-head">
            <span className="tide-idx">{String(index + 1).padStart(2, "0")}</span>
            <span>// {section.title}</span>
          </div>
          <p>{section.blurb}</p>
          <ol className="doc-contents">
            {section.pages.map((page, at) => (
              <li key={page.slug}>
                <span className="doc-contents-n">{section.id === "tour" ? String(at + 1).padStart(2, "0") : "›"}</span>
                <Link to="/docs/$section/$slug" params={{ section: section.id, slug: page.slug }} className="tide-link">
                  {section.id === "std" ? `std/${page.slug}` : page.title}
                </Link>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </>
  );
}
