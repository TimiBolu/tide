import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { SECTIONS, findPage, neighbours } from "../lib/docs";

export const Route = createFileRoute("/docs/$section/$slug")({
  loader: ({ params }) => {
    const page = findPage(params.section, params.slug);
    if (!page) throw notFound();
    const section = SECTIONS.find((s) => s.id === page.section)!;
    const { previous, next } = neighbours(page);
    return {
      page,
      sectionTitle: section.title,
      siblings: section.pages.map((p) => ({ slug: p.slug, title: p.title })),
      previous: previous && { slug: previous.slug, title: previous.title },
      next: next && { slug: next.slug, title: next.title },
    };
  },
  head: ({ loaderData }) => ({
    meta: [{ title: loaderData ? `${loaderData.page.title} | Tide ${loaderData.sectionTitle}` : "Tide Documentation" }],
  }),
  notFoundComponent: () => (
    <section className="flex flex-col gap-y-3">
      <h1 className="tide-h1">No such page</h1>
      <p>
        <Link to="/docs" className="tide-link">Back to the documentation</Link>
      </p>
    </section>
  ),
  component: DocPageView,
});

function DocPageView() {
  const { page, sectionTitle, siblings, previous, next } = Route.useLoaderData();
  const label = (p: { slug: string; title: string }) => (page.section === "std" ? `std/${p.slug}` : p.title);
  return (
    <div className="doc-layout">
      <nav className="doc-side" aria-label={sectionTitle}>
        <Link to="/docs" className="doc-side-head">
          ← Documentation
        </Link>
        <div className="doc-side-title">{sectionTitle}</div>
        <ol>
          {siblings.map((sibling) => (
            <li key={sibling.slug}>
              <Link
                to="/docs/$section/$slug"
                params={{ section: page.section, slug: sibling.slug }}
                className="doc-side-link"
                activeProps={{ className: "doc-side-link doc-side-link-active" }}
              >
                {label(sibling)}
              </Link>
            </li>
          ))}
        </ol>
      </nav>

      <article className="doc-main">
        <div className="tide-eyebrow">// {sectionTitle}</div>
        <h1 className="tide-h1">{page.section === "std" ? `std/${page.slug}` : page.title}</h1>
        {page.headings.length > 2 && (
          <ul className="doc-onpage" aria-label="On this page">
            {page.headings.map((heading) => (
              <li key={heading.id}>
                <a href={`#${heading.id}`}>{heading.text}</a>
              </li>
            ))}
          </ul>
        )}
        <div className="doc-body" dangerouslySetInnerHTML={{ __html: page.html }} />
        <div className="doc-pager">
          {previous ? (
            <Link to="/docs/$section/$slug" params={{ section: page.section, slug: previous.slug }} className="tide-btn-outline">
              ← {label(previous)}
            </Link>
          ) : (
            <span />
          )}
          {next ? (
            <Link to="/docs/$section/$slug" params={{ section: page.section, slug: next.slug }} className="tide-btn">
              {label(next)} →
            </Link>
          ) : (
            <span />
          )}
        </div>
      </article>
    </div>
  );
}
