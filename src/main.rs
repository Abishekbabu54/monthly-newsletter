use std::{fs, io, path::Path};

#[derive(Debug)]
struct Issue { month: String, title: String, alt: String, color: String, photo: Vec<u8>, body: String }
fn invalid(message: &str) -> io::Error { io::Error::new(io::ErrorKind::InvalidData, message) }
fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}
fn valid_month(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 7 && b[4] == b'-' && b[..4].iter().all(u8::is_ascii_digit) && b[5..].iter().all(u8::is_ascii_digit) && matches!(s[5..].parse::<u8>(), Ok(1..=12))
}
fn decode(s: &str) -> io::Result<Vec<u8>> {
    if s.len() > 4_000_000 || s.len() % 4 != 0 { return Err(invalid("Invalid photo size or encoding")); }
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let digit = |b: u8| -> Option<u8> { match b { b'A'..=b'Z' => Some(b-b'A'), b'a'..=b'z' => Some(b-b'a'+26), b'0'..=b'9' => Some(b-b'0'+52), b'+' => Some(62), b'/' => Some(63), _ => None } };
    for (i, c) in s.as_bytes().chunks_exact(4).enumerate() {
        let a = digit(c[0]).ok_or_else(|| invalid("Invalid base64"))?;
        let b = digit(c[1]).ok_or_else(|| invalid("Invalid base64"))?;
        let last = (i+1)*4 == s.len();
        out.push((a << 2) | (b >> 4));
        if c[2] == b'=' { if !last || c[3] != b'=' || b & 15 != 0 { return Err(invalid("Invalid padding")); } continue; }
        let d = digit(c[2]).ok_or_else(|| invalid("Invalid base64"))?;
        out.push((b << 4) | (d >> 2));
        if c[3] == b'=' { if !last || d & 3 != 0 { return Err(invalid("Invalid padding")); } continue; }
        let e = digit(c[3]).ok_or_else(|| invalid("Invalid base64"))?;
        out.push((d << 6) | e);
    }
    if !out.is_empty() && (!out.starts_with(&[255,216,255]) || !out.ends_with(&[255,217])) { return Err(invalid("Expected JPEG photo")); }
    Ok(out)
}
fn parse(raw: &str) -> io::Result<Issue> {
    let mut lines = raw.lines();
    let mut next = || lines.next().ok_or_else(|| invalid("Missing issue field"));
    let month = next()?.to_string(); let title = next()?.to_string(); let alt = next()?.to_string(); let color = next()?.to_string(); let photo = decode(next()?)?;
    let body = lines.collect::<Vec<_>>().join("\n");
    if !valid_month(&month) || title.trim().is_empty() || body.trim().is_empty() || color.len()!=6 || !color.bytes().all(|b| b.is_ascii_hexdigit()) { return Err(invalid("Invalid month, title, text or color")); }
    if !photo.is_empty() && alt.trim().is_empty() { return Err(invalid("A photo needs an alt description")); }
    Ok(Issue { month,title,alt,color,photo,body })
}
fn month_name(s: &str) -> String {
    let names = ["January","February","March","April","May","June","July","August","September","October","November","December"];
    format!("{} {}", names[s[5..].parse::<usize>().unwrap()-1], &s[..4])
}
// Choose readable accent and pale background from the browser-sampled photo RGB.
fn palette(hex: &str) -> (String, String) {
    let channels = [0,2,4].map(|i| u8::from_str_radix(&hex[i..i+2],16).unwrap());
    let dark = channels.map(|c| (c as u16 * 44 / 100) as u8);
    let light = channels.map(|c| ((c as u16 * 10 + 255 * 90)/100) as u8);
    let fmt = |a: [u8;3]| format!("#{:02x}{:02x}{:02x}",a[0],a[1],a[2]);
    (fmt(dark),fmt(light))
}
fn render(issue: &Issue, all: &[Issue], prefix: &str) -> String {
    let (accent,tint) = palette(&issue.color);
    let title = escape(&issue.title);
    let photo = if issue.photo.is_empty() { String::new() } else { format!("<img class=\"cover\" src=\"{prefix}photos/{}.jpg\" alt=\"{}\">",issue.month,escape(&issue.alt)) };
    let body = issue.body.split("\n\n").filter(|p| !p.trim().is_empty()).map(|p| format!("<p>{}</p>",escape(p.trim()).replace('\n',"<br>"))).collect::<Vec<_>>().join("\n");
    let archive = all.iter().map(|i| format!("<a class=\"archive-item\" href=\"{prefix}archive/{}.html\"><span>{}</span><strong>{}</strong><span aria-hidden=\"true\">↗</span></a>",i.month,month_name(&i.month),escape(&i.title))).collect::<Vec<_>>().join("\n");
    format!(r##"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="A monthly personal newsletter"><title>{title} · The Monthly Edit</title><link rel="stylesheet" href="{prefix}style.css"></head><body style="--accent:{accent};--tint:{tint}"><header class="nav"><a class="brand" href="{prefix}index.html">THE MONTHLY EDIT<span>●</span></a><nav><a href="#archive">Archive</a><a href="{prefix}editor.html">Editor</a></nav></header><main><section class="hero"><div class="eyebrow">PERSONAL JOURNAL / {date}</div><h1>{title}</h1><p class="sub">A few things worth remembering.</p></section>{photo}<article class="story"><div class="eyebrow">THE MONTH IN REVIEW</div>{body}</article><section id="archive" class="archive"><div class="eyebrow">THE COLLECTION</div><h2>Past editions</h2>{archive}</section></main><footer>THE MONTHLY EDIT <span>Made with Rust · Hosted on GitHub Pages</span></footer></body></html>"##,date=month_name(&issue.month))
}
fn main() -> io::Result<()> {
    let mut all = Vec::new();
    for item in fs::read_dir("issues")? {
        let path = item?.path();
        if path.extension().and_then(|x|x.to_str()) != Some("issue") { continue; }
        let issue = parse(&fs::read_to_string(&path)?).map_err(|e| invalid(&format!("{}: {e}",path.display())))?;
        if path.file_stem().and_then(|s|s.to_str()) != Some(issue.month.as_str()) { return Err(invalid("Issue filename must match month")); }
        all.push(issue);
    }
    all.sort_by(|a,b| b.month.cmp(&a.month));
    if all.is_empty() { return Err(invalid("No newsletter issues")); }
    if Path::new("dist").exists() { fs::remove_dir_all("dist")?; }
    fs::create_dir_all("dist/archive")?; fs::create_dir_all("dist/photos")?;
    fs::copy("assets/style.css","dist/style.css")?; fs::copy("assets/editor.html","dist/editor.html")?;
    fs::write("dist/.nojekyll", "")?;
    for issue in &all {
        if !issue.photo.is_empty() { fs::write(format!("dist/photos/{}.jpg",issue.month),&issue.photo)?; }
        fs::write(format!("dist/archive/{}.html",issue.month),render(issue,&all,"../"))?;
    }
    fs::write("dist/index.html",render(&all[0],&all,""))?;
    println!("Built {} newsletter edition(s) in dist/",all.len()); Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn validates_months() { assert!(valid_month("2026-12")); assert!(!valid_month("2026-13")); assert!(!valid_month("../oops")); }
    #[test] fn safe_html() { assert_eq!(escape("<script>&"),"&lt;script&gt;&amp;"); }
    #[test] fn theme() { assert_eq!(palette("ffffff"),("#707070".into(),"#ffffff".into())); }
    #[test] fn sample() { assert!(parse(include_str!("../issues/2026-12.issue")).is_ok()); }
    #[test] fn photo() { assert_eq!(decode("/9j/2Q==").unwrap(),vec![255,216,255,217]); assert!(decode("AAAA").is_err()); }
}
