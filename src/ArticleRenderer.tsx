import React, { useEffect, useMemo, useState, type ReactNode } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';

type ArticleRendererProps = {
  html: string;
  lang: string;
  dataSaver: boolean;
  expandedSections: boolean;
  fontSize: number;
  fontStyle: string;
  imageBackground: boolean;
  renderMath: boolean;
  darkTheme: boolean;
  onLinkClick: (title: string) => void;
  pageImageUri?: string;
};

type RenderOptions = Pick<ArticleRendererProps, 'lang' | 'dataSaver' | 'fontSize' | 'fontStyle' | 'imageBackground' | 'renderMath' | 'darkTheme' | 'onLinkClick'> & { onImageClick: (src: string, caption: string) => void; pageImageUri?: string; firstImageSkipped?: boolean };

const ignoredClasses = ['mw-editsection', 'noprint', 'metadata', 'mw-empty-elt'];

function cleanTitle(href: string, lang: string): string | null {
  try {
    const url = new URL(href, 'https://' + lang + '.wikipedia.org');
    if (!url.hostname.endsWith('wikipedia.org') || !url.pathname.startsWith('/wiki/')) return null;
    return decodeURIComponent(url.pathname.slice(6)).replaceAll('_', ' ').split('#')[0];
  } catch { return null; }
}

function renderNode(node: Node, key: string, options: RenderOptions): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue;
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const element = node as HTMLElement;
  const classNames = String(element.className ?? '').split(/\s+/);
  if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'LINK', 'META'].includes(element.tagName) || ignoredClasses.some(name => classNames.includes(name))) return null;
  if (element.hidden || element.getAttribute('aria-hidden') === 'true') return null;
  const tag = element.tagName.toLowerCase();
  if (tag === 'math' || classNames.includes('mwe-math-element')) {
    const annotation = element.querySelector('annotation[encoding="application/x-tex"], annotation[encoding^="application/x-tex"]');
    const sourceImage = element.querySelector('img');
    const latex = (annotation?.textContent || sourceImage?.getAttribute('alt') || element.getAttribute('alt') || element.textContent || '').trim();
    if (!latex) return null;
    if (!options.renderMath) {
      const readable = latex.replace(/\\(?:text|mathrm|mathbf|mathit)\{([^{}]*)\}/g, '$1').replace(/\\times\b/g, '×').replace(/\\cdot\b/g, '·').replace(/\\pi\b/g, 'π').replace(/\\sqrt\{([^{}]*)\}/g, '√($1)');
      return <span key={key} style={{fontFamily:'serif'}}>{readable}</span>;
    }
    const displayMath = element.getAttribute('display')?.toLowerCase() === 'block'
      || Boolean(element.querySelector('.mwe-math-mathml-display, .mwe-math-fallback-image-display'))
      || classNames.some(name => name.includes('display'));
    const dpi = Math.round(160 * (options.fontSize / 16));
    const equationUrl = 'https://latex.codecogs.com/png.image?\\dpi{' + dpi + '}' + encodeURIComponent(latex);
    const image = <img key={key + '-equation'} src={equationUrl} alt={latex} loading="lazy" decoding="async" style={{display:displayMath?'block':'inline',width:'auto',height:'auto',maxWidth:displayMath?'none':'100%',verticalAlign:'middle',filter:options.darkTheme?'invert(1)':undefined}} />;
    return displayMath
      ? <div key={key} role="img" aria-label={latex} style={{display:'block',width:'100%',maxWidth:'100%',overflowX:'auto',boxSizing:'border-box',padding:'4px 16px'}}>{image}</div>
      : image;
  }
  const children = Array.from(element.childNodes).map((child, index) => renderNode(child, key + '-' + index, options));
  if (tag === 'a') {
    const href = element.getAttribute('href') || '';
    const title = cleanTitle(href, options.lang);
    return <a key={key} href={href} title={element.title || undefined} className="article-link" style={{ color: 'var(--md-sys-color-primary)', textDecoration: 'none' }} onClick={event => { if (title) { event.preventDefault(); options.onLinkClick(title); } }}>{children}</a>;
  }
  if (tag === 'img') {
    if (options.dataSaver) return null;
    const srcset = element.getAttribute('srcset') || element.getAttribute('data-srcset') || '';
    const src = element.getAttribute('src') || element.getAttribute('data-src') || element.getAttribute('data-original') || srcset.split(',')[0]?.trim().split(/\s+/)[0] || '';
    if (!src) return null;
    let resolved: string;
    try { resolved = new URL(src, 'https://' + options.lang + '.wikipedia.org').toString(); }
    catch { return null; }
    const caption = element.getAttribute('alt') || element.getAttribute('title') || '';
    const filename = (value: string) => {
      try { return decodeURIComponent(new URL(value, 'https://' + options.lang + '.wikipedia.org').pathname.split('/').pop() || '').replace(/^\d+px-/, ''); }
      catch { return value.split('/').pop()?.replace(/^\d+px-/, '') || value; }
    };
    if (options.pageImageUri && !options.firstImageSkipped && filename(resolved) === filename(options.pageImageUri)) {
      options.firstImageSkipped = true;
      return null;
    }
    return <m3e-card key={key} variant="filled" style={{width:'100%',maxWidth:'512px',alignSelf:'center'}}>
      <img slot="header" src={resolved} alt={caption} loading="lazy" decoding="async" style={{display:'block',width:'100%',height:'auto',objectFit:'contain'}} onClick={event => { event.stopPropagation(); options.onImageClick(resolved.replace(/\/\d+px-/, '/1200px-'), caption); }} />
      {caption && <div slot="content">{caption}</div>}
    </m3e-card>;
  }
  if (tag === 'table' && classNames.includes('infobox')) {
    const rows = Array.from(element.querySelectorAll('tr'));
    const parsedRows = rows.map((row, index) => {
      const cells = Array.from(row.children).filter(cell => cell.tagName === 'TH' || cell.tagName === 'TD') as HTMLElement[];
      const labelCell = cells.find(cell => cell.tagName === 'TH') || null;
      const valueCell = cells.find(cell => cell.tagName === 'TD') || null;
      const headingOnly = !valueCell && Boolean(labelCell) && (index === 0 || Number(labelCell?.getAttribute('colspan') || 1) > 1);
      const cell = valueCell || (headingOnly ? null : labelCell);
      const label = labelCell?.textContent?.replace('[edit]', '').trim() || '';
      if (!cell || headingOnly || /^(image|caption|alt(?:\s.*)?)$/i.test(label)) {
        return { label, heading: headingOnly ? labelCell?.textContent?.trim() || '' : '', value: [] as ReactNode[], hasValue: false };
      }
      // Preserve infobox media so image-bearing facts remain available, as in the Android infobox.
      const cleanCell = cell.cloneNode(true) as HTMLElement;
      const hasText = Boolean(cleanCell.textContent?.trim()) || Boolean(cleanCell.querySelector('a, sup, span'));
      const hasMedia = Boolean(cleanCell.querySelector('img, picture, video'));
      if (!hasText && !hasMedia) return { label, heading: '', value: [] as ReactNode[], hasValue: false };
      const value = Array.from(cleanCell.childNodes).map((child, childIndex) => renderNode(child, key + '-info-' + index + '-' + childIndex, options));
      return { label, heading: '', value, hasValue: true };
    }).filter(row => row.heading || row.hasValue);
    const title = element.querySelector('caption')?.textContent?.trim() || rows.find(row => (row.querySelector('th')?.textContent || '').replace('[edit]', '').trim().toLowerCase() === 'name')?.querySelector('td')?.textContent?.trim() || parsedRows.find(row => row.heading)?.heading || '';
    const visibleRows = parsedRows.filter(row => !row.heading && row.hasValue && !/^(image|caption|alt(?:\s.*)?)$/i.test(row.label));
    return <InfoboxCard key={key} title={title} rows={visibleRows.map((row, index) => ({ key: key + '-info-row-' + index, label: row.label, value: row.value }))} />;
  }
  if (tag === 'table') {
    const label = element.querySelector('caption')?.textContent?.trim() || 'Table';
    return <m3e-card key={key} variant="filled"><div slot="content"><m3e-list-item><span>{label}</span><span slot="supporting-text">Article table</span></m3e-list-item><table>{children}</table></div></m3e-card>;
  }
  if (classNames.includes('gallery')) {
    return <m3e-slide-group key={key} threshold={48} next-page-label="Next gallery images" previous-page-label="Previous gallery images">
      {Array.from(element.children).map((child, index) => <m3e-card key={key + '-gallery-' + index} variant="filled"><div slot="content">{renderNode(child, key + '-gallery-content-' + index, options)}</div></m3e-card>)}
    </m3e-slide-group>;
  }
  if (tag === 'figure' || classNames.includes('thumb') || classNames.includes('gallerybox')) {
    return <div key={key}>{children}</div>;
  }
  const safeTags = new Set(['article','section','div','span','p','br','hr','strong','b','em','i','u','s','sub','sup','blockquote','pre','code','ul','ol','li','dl','dt','dd','h1','h2','h3','h4','h5','h6','abbr','cite','q','small','ruby','rt','rp','math','mrow','mi','mn','mo','msup','msub','mfrac','semantics','annotation','picture','source','figcaption','caption','thead','tbody','tfoot','tr','td','th','colgroup','col','time','details','summary']);
  const safeTag = safeTags.has(tag) ? tag : 'span';
  const props: Record<string, any> = { key };
  if (tag === 'td' || tag === 'th') {
    const colspan = element.getAttribute('colspan'); const rowspan = element.getAttribute('rowspan');
    if (colspan) props.colSpan = Number(colspan);
    if (rowspan) props.rowSpan = Number(rowspan);
    if (tag === 'th') props.scope = element.getAttribute('scope') || 'col';
  }
  if (tag === 'ol' && element.getAttribute('start')) props.start = Number(element.getAttribute('start'));
  if (tag === 'abbr' && element.title) props.title = element.title;
  if (element.id) props.id = element.id;
  if (element.className) props.className = element.className;
  if (element.getAttribute('dir')) props.dir = element.getAttribute('dir');
  if (element.getAttribute('lang')) props.lang = element.getAttribute('lang');
  return React.createElement(safeTag, props, ...children);
}

function InfoboxCard({ title, rows }: { title: string; rows: { key: string; label: string; value: ReactNode }[] }) {
  const [expanded, setExpanded] = useState(false);
  return <m3e-expansion-panel
    className="article-infobox"
    open={expanded}
    toggle-position="before"
    toggle-direction="vertical"
    onToggle={event => setExpanded((event.currentTarget as HTMLElement & { open: boolean }).open)}
    style={{'--m3e-expansion-panel-container-color':'var(--md-sys-color-surface-container)','--m3e-expansion-panel-shape':'28px','--m3e-expansion-panel-open-shape':'28px'} as React.CSSProperties}
  >
    <m3e-list-item slot="header" style={{paddingBlock:'8px',minHeight:'72px'}}>
      <span>Infobox</span>
      {!expanded && title && <span slot="supporting-text" className="infobox-compact-title">{title}</span>}
    </m3e-list-item>
    <div className="infobox-facts">
      {title && <m3e-heading level="3" variant="headline" size="medium" style={{fontFamily:'serif',padding:'8px 0'}}>{title}</m3e-heading>}
      {rows.map(row => <div className="infobox-fact" key={row.key}>
        <strong>{row.label}</strong>
        <div>{row.value}</div>
      </div>)}
    </div>
    <m3e-icon-button slot="actions" variant="tonal" aria-label="Collapse infobox" onClick={() => setExpanded(false)}>
      <m3e-icon variant="rounded" name="keyboard_arrow_up" />
    </m3e-icon-button>
  </m3e-expansion-panel>;
}

function ArticleSection({ title, headingId, initiallyExpanded, children }: { title: string; headingId?: string; initiallyExpanded: boolean; children: ReactNode }) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  useEffect(() => setExpanded(initiallyExpanded), [initiallyExpanded, title]);
  return <m3e-expansion-panel className="article-section" toggle-position="before" toggle-direction="vertical" open={expanded} onToggle={(event) => setExpanded((event.currentTarget as HTMLElement & { open: boolean }).open)} style={{ '--m3e-expansion-panel-container-color': 'var(--md-sys-color-surface-container-low)', '--m3e-expansion-panel-content-padding': '0 16px 16px' } as React.CSSProperties}>
    <span slot="header" id={headingId}><m3e-heading level="3" variant="headline" size="medium" style={{ fontFamily: 'serif' }}>{title}</m3e-heading></span>
    {children}
  </m3e-expansion-panel>;
}

export default function ArticleRenderer({ html, lang, dataSaver, expandedSections, fontSize, fontStyle, imageBackground, renderMath, darkTheme, pageImageUri, onLinkClick }: ArticleRendererProps) {
  const [selectedImage, setSelectedImage] = useState<{ src: string; caption: string } | null>(null);
  const sections = useMemo(() => {
    const document = new DOMParser().parseFromString(html, 'text/html');
    const body: HTMLElement = document.querySelector<HTMLElement>('.mw-parser-output') || document.querySelector<HTMLElement>('body') || document.documentElement;
    document.querySelectorAll('h2,h3').forEach((heading,index)=>{if(!heading.id)heading.id='heading-'+index;});
    // Extract the infobox itself rather than removing its containing wrapper/section,
    // which can also contain the opening paragraphs of the article.
    const lead = body.querySelector<HTMLElement>('table.infobox') || body.querySelector<HTMLElement>('.infobox');
    lead?.remove();
    const sourceNodes = Array.from(body.children).filter(element => !['SCRIPT','STYLE','NAV'].includes(element.tagName) && !element.classList.contains('mw-jump-link')) as HTMLElement[];
    // Android intentionally hides these end-matter sections in article reading.
    const hiddenSectionTitles = new Set(['external links', 'footnotes', 'bibliography', 'notes', 'reference notes']);
    const nodes: HTMLElement[] = [];
    let omitSection = false;
    for (const element of sourceNodes) {
      const sectionHeading = element.tagName === 'H2' ? element : element.querySelector<HTMLElement>(':scope > h2');
      if (sectionHeading) {
        const headingText = (sectionHeading.textContent || '').replace('[edit]', '').trim().toLowerCase();
        omitSection = hiddenSectionTitles.has(headingText.replace(/\\s+/g, ' '));
      }
      if (!omitSection) nodes.push(element);
    }
    const groups: { heading: HTMLElement | null; nodes: HTMLElement[] }[] = [];
    let current: { heading: HTMLElement | null; nodes: HTMLElement[] } = { heading: null, nodes: [] };
    for (const element of nodes) {
      const heading: HTMLElement | null = element.tagName === 'H2' ? element : element.querySelector<HTMLElement>(':scope > h2');
      if (heading) {
        if (current.nodes.length || current.heading) groups.push(current);
        // REST HTML may wrap an h2 and that section's body in the same section element.
        // Keep the wrapper's non-heading children instead of accidentally discarding them.
        const nestedContent = element === heading
          ? []
          : Array.from(element.children).filter(child => child !== heading) as HTMLElement[];
        current = { heading, nodes: nestedContent };
      } else current.nodes.push(element);
    }
    if (current.nodes.length || current.heading) groups.push(current);
    return { lead, groups };
  }, [html]);
  const options: RenderOptions = { lang, dataSaver, fontSize, fontStyle, imageBackground, renderMath, darkTheme, pageImageUri, firstImageSkipped: false, onLinkClick, onImageClick: (src, caption) => setSelectedImage({ src, caption }) };
  return <div className="article-content" style={{ fontFamily: fontStyle === 'serif' ? 'serif' : 'Roboto, Arial, sans-serif', fontSize: fontSize + 'px', lineHeight: 1.5, letterSpacing: '0.5px' }}>
    {pageImageUri && !dataSaver && <m3e-card variant="filled" style={{width:'100%',maxWidth:'512px',alignSelf:'center'}}><img slot="header" src={pageImageUri} alt="Article lead image" loading="lazy" decoding="async" style={{display:'block',width:'100%',height:'auto',objectFit:'contain'}} onClick={event => { event.stopPropagation(); setSelectedImage({ src: pageImageUri.replace(/\/\d+px-/, '/1200px-'), caption: 'Article lead image' }); }} /></m3e-card>}
    {sections.lead && <section className="article-lead">{renderNode(sections.lead, 'article-lead', options)}</section>}
    {sections.groups.map((section, index) => {
      const children = section.nodes.map((node, childIndex) => renderNode(node, index + '-' + childIndex, options));
      if (!section.heading) return <section key={'intro-' + index}>{children}</section>;
      const title = section.heading.querySelector('h2')?.textContent?.replace('[edit]', '').trim() || section.heading.textContent?.replace('[edit]', '').trim() || 'Section';
      const headingId = section.heading.querySelector('h2')?.id || section.heading.id || undefined;
      return <ArticleSection key={'section-' + index} title={title} headingId={headingId} initiallyExpanded={expandedSections}>{children}</ArticleSection>;
    })}
    <m3e-dialog open={Boolean(selectedImage)} dismissible close-label="Close image" onClick={event => { if (event.target === event.currentTarget) setSelectedImage(null); }}>
      <span slot="header">Image</span>
      {selectedImage && <m3e-card variant="filled"><img slot="header" src={selectedImage.src} alt={selectedImage.caption} /><m3e-list-item slot="content">{selectedImage.caption || 'Image'}</m3e-list-item></m3e-card>}
      {selectedImage && <div slot="actions">
        <m3e-button variant="tonal" onClick={async () => {
          const shareData = { title: selectedImage.caption || 'Image', url: selectedImage.src };
          if (typeof navigator.share === 'function') {
            try { await navigator.share(shareData); return; } catch (error) {
              if (error instanceof DOMException && error.name === 'AbortError') return;
            }
          }
          try { await navigator.clipboard.writeText(selectedImage.src); } catch { /* Clipboard access may be unavailable. */ }
        }}>Share</m3e-button>
        <m3e-button variant="tonal" onClick={() => { void openUrl(selectedImage.src); }}>Open in browser</m3e-button>
        <m3e-button variant="filled" onClick={() => setSelectedImage(null)}>Close</m3e-button>
      </div>}
    </m3e-dialog>
  </div>;
}
