use std::{collections::BTreeMap, fs, io, path::Path};

const MAX_PHOTOS: usize = 6;

#[derive(Debug)]
struct Photo {
    alt: String,
    data: Vec<u8>,
}

#[derive(Debug)]
struct Issue {
    month: String,
    title: String,
    color: String,
    photos: Vec<Photo>,
    body: String,
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn valid_month(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 7
        && b[4] == b'-'
        && b[..4].iter().all(u8::is_ascii_digit)
        && b[5..].iter().all(u8::is_ascii_digit)
        && matches!(s[5..].parse::<u8>(), Ok(1..=12))
}

fn decode(s: &str) -> io::Result<Vec<u8>> {
    if s.len() > 4_000_000 || s.len() % 4 != 0 {
        return Err(invalid("Invalid photo size or encoding"));
    }
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let digit = |b: u8| -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    for (i, c) in s.as_bytes().chunks_exact(4).enumerate() {
        let a = digit(c[0]).ok_or_else(|| invalid("Invalid base64"))?;
        let b = digit(c[1]).ok_or_else(|| invalid("Invalid base64"))?;
        let last = (i + 1) * 4 == s.len();
        out.push((a << 2) | (b >> 4));
        if c[2] == b'=' {
            if !last || c[3] != b'=' || b & 15 != 0 {
                return Err(invalid("Invalid padding"));
            }
            continue;
        }
        let d = digit(c[2]).ok_or_else(|| invalid("Invalid base64"))?;
        out.push((b << 4) | (d >> 2));
        if c[3] == b'=' {
            if !last || d & 3 != 0 {
                return Err(invalid("Invalid padding"));
            }
            continue;
        }
        let e = digit(c[3]).ok_or_else(|| invalid("Invalid base64"))?;
        out.push((d << 6) | e);
    }
    if !out.is_empty() && (!out.starts_with(&[255, 216, 255]) || !out.ends_with(&[255, 217])) {
        return Err(invalid("Expected JPEG photo"));
    }
    Ok(out)
}

fn parse(raw: &str) -> io::Result<Issue> {
    let mut lines = raw.lines();
    let mut next = || lines.next().ok_or_else(|| invalid("Missing issue field"));
    let month = next()?.to_string();
    let title = next()?.to_string();
    let legacy_alt = next()?.to_string();
    let color = next()?.to_string();
    let photo_field = next()?.to_string();

    let photos = if let Some(count) = photo_field.strip_prefix("@photos-v1:") {
        let count = count
            .parse::<usize>()
            .map_err(|_| invalid("Invalid photo count"))?;
        if count > MAX_PHOTOS {
            return Err(invalid("Too many photos"));
        }
        let mut photos = Vec::with_capacity(count);
        for _ in 0..count {
            let alt = next()?.to_string();
            if alt.trim().is_empty() {
                return Err(invalid("A photo needs an alt description"));
            }
            let data = decode(next()?)?;
            if data.is_empty() {
                return Err(invalid("A photo cannot be empty"));
            }
            photos.push(Photo { alt, data });
        }
        photos
    } else {
        let data = decode(&photo_field)?;
        if data.is_empty() {
            Vec::new()
        } else {
            if legacy_alt.trim().is_empty() {
                return Err(invalid("A photo needs an alt description"));
            }
            vec![Photo {
                alt: legacy_alt,
                data,
            }]
        }
    };

    let body = lines.collect::<Vec<_>>().join("\n");
    if !valid_month(&month)
        || title.trim().is_empty()
        || body.trim().is_empty()
        || color.len() != 6
        || !color.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(invalid("Invalid month, title, text or color"));
    }
    Ok(Issue {
        month,
        title,
        color,
        photos,
        body,
    })
}

fn month_name(s: &str) -> String {
    let names = [
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
    ];
    format!(
        "{} {}",
        names[s[5..].parse::<usize>().unwrap() - 1],
        &s[..4]
    )
}

fn palette(hex: &str) -> (String, String) {
    let channels = [0, 2, 4].map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap());
    let dark = channels.map(|c| (c as u16 * 44 / 100) as u8);
    let light = channels.map(|c| ((c as u16 * 10 + 255 * 90) / 100) as u8);
    let fmt = |a: [u8; 3]| format!("#{:02x}{:02x}{:02x}", a[0], a[1], a[2]);
    (fmt(dark), fmt(light))
}

fn body_html(body: &str) -> String {
    body.split("\n\n")
        .filter(|p| !p.trim().is_empty())
        .map(|p| format!("<p>{}</p>", escape(p.trim()).replace('\n', "<br>")))
        .collect::<Vec<_>>()
        .join("\n")
}

fn gallery_html(issue: &Issue, prefix: &str) -> String {
    if issue.photos.is_empty() {
        return String::new();
    }
    let photos = issue
        .photos
        .iter()
        .enumerate()
        .map(|(index, photo)| {
            format!(
                "<figure><img class=\"cover\" src=\"{prefix}photos/{}-{index}.jpg\" alt=\"{}\"></figure>",
                issue.month,
                escape(&photo.alt)
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!("<div class=\"gallery\">{photos}</div>")
}

fn render(issue: &Issue, prefix: &str) -> String {
    let (accent, tint) = palette(&issue.color);
    let title = escape(&issue.title);
    let date = month_name(&issue.month);
    let gallery = gallery_html(issue, prefix);
    format!(
        r##"<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="The Monthly Edit — {date}">
<meta name="newsletter-edition" content="{}">
<title>{title} · The Monthly Edit</title><link rel="stylesheet" href="{prefix}style.css"></head>
<body style="--accent:{accent};--tint:{tint}">
<header class="nav"><a class="brand" href="{prefix}index.html">THE MONTHLY EDIT<span>✳</span></a>
<nav><a href="{prefix}archive/index.html">Archive</a><button class="theme-toggle" type="button" data-theme-toggle aria-pressed="false">Dark mode</button></nav></header>
<main><section class="hero"><div class="eyebrow">PERSONAL JOURNAL / {date}</div><h1>{title}</h1>
<p class="sub">A few things worth remembering.</p></section>{gallery}
<article class="story"><div class="eyebrow">THE MONTH IN REVIEW</div>{}</article>
<section class="archive-teaser"><div><div class="eyebrow">THE COLLECTION</div><h2>Every month, remembered.</h2></div>
<a class="button-link" href="{prefix}archive/index.html">Explore the archive <span aria-hidden="true">↗</span></a></section></main>
<footer><span>THE MONTHLY EDIT</span><span>A personal journal, published monthly.</span></footer>
<script src="{prefix}site.js" defer></script></body></html>"##,
        issue.month,
        body_html(&issue.body)
    )
}

fn archive_page(issues: &[Issue]) -> String {
    let mut years: BTreeMap<&str, Vec<&Issue>> = BTreeMap::new();
    for issue in issues {
        years.entry(&issue.month[..4]).or_default().push(issue);
    }
    let content = years
        .iter()
        .rev()
        .map(|(year, editions)| {
            let months = editions
                .iter()
                .map(|issue| {
                    format!(
                        r#"<a class="archive-card" href="{}.html"><span>{}</span><strong>{}</strong><span class="read-more">Read edition <b aria-hidden="true">↗</b></span></a>"#,
                        issue.month,
                        month_name(&issue.month),
                        escape(&issue.title)
                    )
                })
                .collect::<Vec<_>>()
                .join("\n");
            format!(
                r#"<section class="archive-year"><h2>{year}</h2><div class="archive-grid">{months}</div></section>"#
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        r#"<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="Browse every edition of The Monthly Edit.">
<title>Archive · The Monthly Edit</title><link rel="stylesheet" href="../style.css"></head>
<body><header class="nav"><a class="brand" href="../index.html">THE MONTHLY EDIT<span>✳</span></a>
<nav><a href="../index.html">Latest issue</a><button class="theme-toggle" type="button" data-theme-toggle aria-pressed="false">Dark mode</button></nav></header>
<main class="archive-page"><section class="hero"><div class="eyebrow">THE COLLECTION</div><h1>One month at a time.</h1>
<p class="sub">Every edition, kept in its place.</p></section>{content}</main>
<footer><span>THE MONTHLY EDIT</span><span>Every chapter stays here.</span></footer>
<script src="../site.js" defer></script></body></html>"#
    )
}

fn main() -> io::Result<()> {
    let mut all = Vec::new();
    for item in fs::read_dir("issues")? {
        let path = item?.path();
        if path.extension().and_then(|x| x.to_str()) != Some("issue") {
            continue;
        }
        let issue = parse(&fs::read_to_string(&path)?)
            .map_err(|e| invalid(&format!("{}: {e}", path.display())))?;
        if path.file_stem().and_then(|s| s.to_str()) != Some(issue.month.as_str()) {
            return Err(invalid("Issue filename must match month"));
        }
        all.push(issue);
    }
    all.sort_by(|a, b| b.month.cmp(&a.month));
    if all.is_empty() {
        return Err(invalid("No newsletter issues"));
    }
    if Path::new("dist").exists() {
        fs::remove_dir_all("dist")?;
    }
    fs::create_dir_all("dist/archive")?;
    fs::create_dir_all("dist/photos")?;
    fs::copy("assets/style.css", "dist/style.css")?;
    fs::copy("assets/editor.html", "dist/editor.html")?;
    fs::copy("assets/dashboard.js", "dist/dashboard.js")?;
    fs::copy("assets/publisher.mjs", "dist/publisher.mjs")?;
    fs::copy("assets/site.js", "dist/site.js")?;
    fs::write("dist/.nojekyll", "")?;

    for issue in &all {
        for (index, photo) in issue.photos.iter().enumerate() {
            fs::write(
                format!("dist/photos/{}-{index}.jpg", issue.month),
                &photo.data,
            )?;
        }
        fs::write(
            format!("dist/archive/{}.html", issue.month),
            render(issue, "../"),
        )?;
    }
    fs::write("dist/archive/index.html", archive_page(&all))?;
    fs::write("dist/index.html", render(&all[0], ""))?;
    println!(
        "Built the latest edition and archive for {} newsletter edition(s) in dist/",
        all.len()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEGACY: &str = "2026-12\nA new chapter\n\n406f62\n\nA short sample story.\n";

    #[test]
    fn validates_months() {
        assert!(valid_month("2026-12"));
        assert!(!valid_month("2026-13"));
        assert!(!valid_month("../oops"));
    }

    #[test]
    fn safe_html() {
        assert_eq!(escape("<script>&"), "&lt;script&gt;&amp;");
    }

    #[test]
    fn theme() {
        assert_eq!(palette("ffffff"), ("#707070".into(), "#ffffff".into()));
    }

    #[test]
    fn loads_existing_issue_format() {
        let issue = parse(LEGACY).unwrap();
        assert_eq!(issue.month, "2026-12");
        assert_eq!(issue.photos.len(), 0);
    }

    #[test]
    fn loads_existing_single_photo_issue_format() {
        let raw = "2025-04\nCafé by the sea\nA cup by the water\n406f62\n/9j/2Q==\nA lovely day.\n";
        let issue = parse(raw).unwrap();
        assert_eq!(issue.photos.len(), 1);
        assert_eq!(issue.photos[0].alt, "A cup by the water");
        assert_eq!(gallery_html(&issue, "../"), "<div class=\"gallery\"><figure><img class=\"cover\" src=\"../photos/2025-04-0.jpg\" alt=\"A cup by the water\"></figure></div>");
    }

    #[test]
    fn parses_multiple_photos_in_new_issue_format() {
        let raw = "2026-11\nA story\n\n406f62\n@photos-v1:2\nFirst photo\n/9j/2Q==\nSecond photo\n/9j/2Q==\nA short story.\n";
        let issue = parse(raw).unwrap();
        assert_eq!(issue.photos.len(), 2);
        assert_eq!(issue.photos[1].alt, "Second photo");
        assert_eq!(issue.photos[0].data, vec![255, 216, 255, 217]);
        let page = render(&issue, "");
        assert!(page.contains(r#"src="photos/2026-11-0.jpg" alt="First photo""#));
        assert!(page.contains(r#"src="photos/2026-11-1.jpg" alt="Second photo""#));
    }

    #[test]
    fn rejects_too_many_photos_and_missing_alt_text() {
        assert!(parse("2026-11\nTitle\n\n406f62\n@photos-v1:7\nBody\n").is_err());
        assert!(parse("2026-11\nTitle\n\n406f62\n@photos-v1:1\n\n/9j/2Q==\nBody\n").is_err());
    }

    #[test]
    fn latest_issue_page_and_grouped_archive_are_public_reader_pages() {
        let issue = parse(LEGACY).unwrap();
        let page = render(&issue, "");
        assert!(page.contains(&format!("<h1>{}</h1>", escape(&issue.title))));
        assert!(!page.contains("PUBLISHING STUDIO"));
        let archive = archive_page(&[issue]);
        assert!(archive.contains("<h2>2026</h2>"));
        assert!(archive.contains("December 2026"));
        assert!(archive.contains("2026-12.html"));
    }

    #[test]
    fn formats_month_labels() {
        assert_eq!(month_name("2026-12"), "December 2026");
    }

    #[test]
    fn photo() {
        assert_eq!(decode("/9j/2Q==").unwrap(), vec![255, 216, 255, 217]);
        assert!(decode("AAAA").is_err());
    }
}
