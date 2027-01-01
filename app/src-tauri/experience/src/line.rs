pub fn display_text(line: &str) -> String {
    let mut t = line.trim().trim_start_matches(['-', '*']).trim().to_string();
    let b = t.as_bytes();
    if b.len() >= 5 && b[2] == b':' && [0, 1, 3, 4].iter().all(|&i| b[i].is_ascii_digit()) {
        t = t[5..].trim().to_string();
    }
    if let Some(i) = t.rfind(" [score=") {
        if t.ends_with(']') {
            t.truncate(i);
        }
    }
    t
}
