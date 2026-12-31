import { PageTitle } from "@/components/admin/ui";
import {
  ALLOWED_VARIABLE,
  BUILD_LIMITS,
  CARD_PLAN,
  COUNT_LIMITS,
  TAB_HELP,
  TEXT_LIMITS,
} from "@/lib/admin/guide";
import { NAV } from "@/lib/admin/nav";

const H2 = "mb-3 text-2xl font-extrabold";

export default function Guide() {
  return (
    <div className="max-w-3xl space-y-10" data-testid="guide">
      <div>
        <PageTitle>Guide</PageTitle>
        <p className="text-muted">
          What each tab is for, how much text fits, and what to do when Site limits shows a warning.
        </p>
      </div>

      <section aria-labelledby="tabs">
        <h2 id="tabs" className={H2}>
          What each tab is for
        </h2>
        <dl className="space-y-3" data-testid="guide-tabs">
          {NAV.map(([path, label]) => (
            <div key={path}>
              <dt className="font-bold">{label}</dt>
              <dd>{TAB_HELP[path]}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="where">
        <h2 id="where" className={H2}>
          Where a section shows
        </h2>
        <p data-testid="guide-where">
          Profile, Experience, Education, Skills, Text and Gallery sections have a choice called
          Where to show it: on the home page, or on a page of their own that the menu links to. It
          takes effect when you publish the section and build the site, and a hidden section shows
          nowhere.
        </p>
      </section>

      <section aria-labelledby="limits">
        <h2 id="limits" className={H2}>
          How much fits
        </h2>
        <ul className="list-disc space-y-1 pl-5" data-testid="guide-limits">
          <li>Section title: up to {TEXT_LIMITS.sectionTitle} characters.</li>
          <li>About text: up to {TEXT_LIMITS.aboutText} characters.</li>
          <li>Project title: up to {TEXT_LIMITS.projectTitle} characters.</li>
          <li>Project short description: up to {TEXT_LIMITS.projectSummary} characters.</li>
          <li>Project case study: up to {TEXT_LIMITS.projectCaseStudy} characters.</li>
          <li>Project category: up to {TEXT_LIMITS.projectCategory} characters.</li>
          <li>
            One project: up to {COUNT_LIMITS.tags} tags, {COUNT_LIMITS.links} links,{" "}
            {COUNT_LIMITS.extraFields} extra fields and {COUNT_LIMITS.images} images.
          </li>
          <li>Image alt text: up to {TEXT_LIMITS.altText} characters. Caption: up to {TEXT_LIMITS.caption}.</li>
        </ul>
        <p className="mt-3">
          These are the most the editor accepts. The home page is planned for smaller cards, below.
        </p>
      </section>

      <section aria-labelledby="card">
        <h2 id="card" className={H2}>
          A project card
        </h2>
        <p className="mb-2">The rule of thumb for each project card on the home page:</p>
        <ul className="list-disc space-y-1 pl-5" data-testid="guide-card">
          <li>Short description: about {CARD_PLAN.summary} characters or fewer.</li>
          <li>Tags: {CARD_PLAN.tags} or fewer.</li>
          <li>Links: {CARD_PLAN.links} or fewer.</li>
        </ul>
        <p className="mt-3">
          A bigger card can still be saved, and the project editor says when a card is past this.
          Many bigger cards together can make a site build fail, so keep to the rule of thumb unless
          you have checked Site limits.
        </p>
      </section>

      <section aria-labelledby="site-limits">
        <h2 id="site-limits" className={H2}>
          What the Site limits numbers mean
        </h2>
        <p className="mb-3">
          Every site build measures the home page and leaves a report. Site limits in Settings, and
          the notice under Publish, show the report of the last build. A build over a limit fails,
          and the live site stays on the last good build.
        </p>
        <dl className="space-y-3" data-testid="guide-site-limits">
          <div>
            <dt className="font-bold">Home page JS</dt>
            <dd>
              The JavaScript a browser loads first on the home page, compressed. The target is{" "}
              {BUILD_LIMITS.homeJsKb} kB. You can allow more, up to {BUILD_LIMITS.allowedMaxKb} kB, with{" "}
              <code>{ALLOWED_VARIABLE}</code>. Room left is counted against that allowed figure,
              because a build fails only when it goes over it.
            </dd>
          </div>
          <div>
            <dt className="font-bold">Header line</dt>
            <dd>
              The longest line of the site&apos;s security headers file. Cloudflare refuses a line
              over {BUILD_LIMITS.headerLine} characters, and this cannot be raised. Each inline script
              on a page adds {BUILD_LIMITS.inlineScriptChars} characters to that page&apos;s line.
            </dd>
          </div>
          <div>
            <dt className="font-bold">Project cards on the home page</dt>
            <dd>How many cards the last build found on the home page. It is a count, not a limit.</dd>
          </div>
        </dl>

        <h3 className="mb-2 mt-5 text-lg font-bold">When a warning shows</h3>
        <ul className="list-disc space-y-2 pl-5" data-testid="guide-warnings">
          <li>
            <b>Under 1 kB left, or close to the limit.</b> Shorten something before adding more:
            trim project short descriptions and remove tags and links beyond the rule of thumb.
            Then Publish and check Site limits again.
          </li>
          <li>
            <b>Over the target but allowed by you.</b> The build passed because of{" "}
            <code>{ALLOWED_VARIABLE}</code>. Treat it as a temporary allowance and shorten content
            when you can.
          </li>
          <li>
            <b>The latest publish has not gone live.</b> The build failed or is still running. Wait a
            few minutes, then open Deployments in Cloudflare Pages and read the build log. The live
            site keeps the last good build meanwhile.
          </li>
          <li>
            <b>No build report found.</b> The figures appear after the next site build. Publish
            something, or use Retry deployment in Cloudflare.
          </li>
          <li>
            <b>The header line is near {BUILD_LIMITS.headerLine}.</b> Shorten cards as above. The
            limit itself cannot be changed.
          </li>
        </ul>
        <p className="mt-3">
          To allow more home page JS for a while, set <code>{ALLOWED_VARIABLE}</code> (a figure from{" "}
          {BUILD_LIMITS.homeJsKb} to {BUILD_LIMITS.allowedMaxKb}) in Cloudflare: the Pages project,
          Settings, Variables and Secrets, for Production and for Preview. It takes effect at the next
          build.
        </p>
      </section>

      <section aria-labelledby="order">
        <h2 id="order" className={H2}>
          The order of work
        </h2>
        <ol className="list-decimal space-y-1 pl-5" data-testid="guide-order">
          <li>Write: edit the text of a section and save the draft.</li>
          <li>Add images in Media, attach them in the section, and write alt text for each that says what it shows.</li>
          <li>Publish the section. Visitors see nothing new until you do.</li>
          <li>Wait for the build. The notice under Publish says when it is in progress and when it is done.</li>
          <li>Check Site limits in Settings for room left and any warning.</li>
        </ol>
      </section>
    </div>
  );
}
