//! Pane Help (#1301): the bundled lesson file and Guide's Soul, compiled into
//! the app, and the parser for the lesson file (`docs/spec/onboarding.md` §6.8).

pub const LESSONS_MD: &str = include_str!("lessons.md");
pub const GUIDE_SOUL: &str = include_str!("guide-soul.md");

#[derive(Debug, Default, PartialEq)]
pub struct HelpDoc {
    pub session_name: String,
    pub agent_name: String,
    pub agent_description: String,
    pub list_title: String,
    pub lessons: Vec<Lesson>,
}

#[derive(Debug, PartialEq)]
pub struct Lesson {
    pub number: usize,
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub applies_to_openclaw: bool,
    pub guide_says: String,
    pub try_it: String,
    pub menu_labels: Vec<String>,
    pub templates: Vec<String>,
}

/// Reads a lesson file. An error names the header or lesson, and the field.
pub fn parse(_text: &str) -> Result<HelpDoc, String> {
    Ok(HelpDoc::default())
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEADER: &str = "- **Session name:** Help\n\
- **Agent name:** Ada\n\
- **Agent description:** The helper\n\
- **Lesson list page title:** Start here\n";

    fn lesson(number: usize, id: &str) -> String {
        format!(
            "\n## Lesson {number}\n\
- **Id:** {id}\n\
- **Title:** A title\n\
- **Subtitle:** A subtitle\n\
- **Applies to OpenClaw:** yes\n\
\n**Guide says**\n\
\nFirst line.\n\
\n- **Bold:** a bullet with “quotes” and it’s apostrophe.\n\
\n**Try it:** ask “Hello”\n\
\n**Menu labels named:** Home, Save & Test.\n"
        )
    }

    fn sample() -> String {
        format!("{HEADER}{}{}", lesson(1, "one"), lesson(2, "two"))
    }

    fn error_for(text: &str) -> String {
        parse(text).expect_err("the parser accepted a broken lesson file")
    }

    #[test]
    fn help_parser_reads_header_and_every_field() {
        let doc = parse(&sample()).unwrap();
        assert_eq!(doc.session_name, "Help");
        assert_eq!(doc.agent_name, "Ada");
        assert_eq!(doc.agent_description, "The helper");
        assert_eq!(doc.list_title, "Start here");
        assert_eq!(doc.lessons.len(), 2);
        assert_eq!(
            doc.lessons[0],
            Lesson {
                number: 1,
                id: "one".into(),
                title: "A title".into(),
                subtitle: "A subtitle".into(),
                applies_to_openclaw: true,
                guide_says: "First line.\n\n- **Bold:** a bullet with “quotes” and it’s apostrophe."
                    .into(),
                try_it: "ask “Hello”".into(),
                menu_labels: vec!["Home".into(), "Save & Test".into()],
                templates: vec![],
            }
        );
    }

    #[test]
    fn help_parser_reads_no_and_named_templates_with_crlf_endings() {
        let text = format!("{HEADER}{}", lesson(1, "one"))
            .replace("OpenClaw:** yes", "OpenClaw:** no")
            + "\n**Templates named:** Writer, Researcher.\n";
        let doc = parse(&text.replace('\n', "\r\n")).unwrap();
        assert!(!doc.lessons[0].applies_to_openclaw);
        assert_eq!(doc.lessons[0].templates, ["Writer", "Researcher"]);
        assert!(!doc.lessons[0].guide_says.contains('\r'));
    }

    /// The lines of each required field in `lesson()`, with the name an error uses.
    const FIELDS: [(&str, &str); 6] = [
        ("Id", "- **Id:** one\n"),
        ("Title", "- **Title:** A title\n"),
        ("Subtitle", "- **Subtitle:** A subtitle\n"),
        ("Applies to OpenClaw", "- **Applies to OpenClaw:** yes\n"),
        ("Try it", "**Try it:** ask “Hello”\n"),
        ("Menu labels named", "**Menu labels named:** Home, Save & Test.\n"),
    ];

    #[test]
    fn help_parser_rejects_a_missing_or_empty_lesson_field() {
        let good = format!("{HEADER}{}", lesson(1, "one"));
        for (name, line) in FIELDS {
            let label = &line[..line.find(":**").unwrap() + 3];
            for broken in [good.replace(line, ""), good.replace(line, &format!("{label}\n"))] {
                assert_ne!(broken, good);
                let error = error_for(&broken);
                assert!(
                    error.contains("lesson 1") && error.contains(name),
                    "{name}: {error}"
                );
            }
        }
    }

    #[test]
    fn help_parser_rejects_missing_or_empty_guide_says() {
        let good = format!("{HEADER}{}", lesson(1, "one"));
        let body = "\nFirst line.\n\n- **Bold:** a bullet with “quotes” and it’s apostrophe.\n";
        for broken in [
            good.replace("**Guide says**\n", ""),
            good.replace(body, ""),
        ] {
            assert_ne!(broken, good);
            let error = error_for(&broken);
            assert!(error.contains("lesson 1"), "{error}");
        }
        assert!(error_for(&good.replace(body, "")).contains("Guide says"));
    }

    #[test]
    fn help_parser_rejects_a_missing_or_empty_header_value() {
        for line in HEADER.split_inclusive('\n') {
            let name = &line[4..line.find(":**").unwrap()];
            let label = &line[..line.find(":**").unwrap() + 3];
            for header in [HEADER.replace(line, ""), HEADER.replace(line, &format!("{label}\n"))] {
                let error = error_for(&format!("{header}{}", lesson(1, "one")));
                assert!(
                    error.contains("header") && error.contains(name),
                    "{name}: {error}"
                );
            }
        }
    }

    #[test]
    fn help_parser_rejects_unknown_fields() {
        let good = format!("{HEADER}{}", lesson(1, "one"));
        for (broken, place) in [
            (good.replacen("- **Id:**", "- **Colour:** red\n- **Id:**", 1), "lesson 1"),
            (good.replace("First line.\n", "First line.\n**On the Desk:** a list\n"), "lesson 1"),
            (good.replace("\n**Try it:**", "\n**Build notes:** internal\n\n**Try it:**"), "lesson 1"),
            (good.clone() + "\n**On the Desk:** a list\n", "lesson 1"),
            (good.replacen("- **Agent name:**", "- **Colour:** red\n- **Agent name:**", 1), "header"),
        ] {
            assert_ne!(broken, good);
            let error = error_for(&broken);
            assert!(error.contains(place) && error.contains("unknown"), "{error}");
        }
    }

    #[test]
    fn help_parser_rejects_a_repeated_field() {
        let text = format!("{HEADER}{}", lesson(1, "one"))
            .replace("- **Title:** A title\n", "- **Title:** A title\n- **Title:** Again\n");
        let error = error_for(&text);
        assert!(error.contains("lesson 1") && error.contains("Title"), "{error}");
    }

    #[test]
    fn help_parser_rejects_a_duplicate_id() {
        let error = error_for(&format!("{HEADER}{}{}", lesson(1, "one"), lesson(2, "one")));
        assert!(error.contains("lesson 2") && error.contains("Id"), "{error}");
    }

    #[test]
    fn help_parser_rejects_lesson_numbers_out_of_order() {
        for text in [
            format!("{HEADER}{}{}", lesson(2, "one"), lesson(1, "two")),
            format!("{HEADER}{}{}", lesson(1, "one"), lesson(3, "two")),
        ] {
            let error = error_for(&text);
            assert!(error.contains("number"), "{error}");
        }
    }

    #[test]
    fn help_parser_rejects_an_openclaw_value_other_than_yes_or_no() {
        let text = format!("{HEADER}{}", lesson(1, "one"))
            .replace("OpenClaw:** yes", "OpenClaw:** no. Skipped.");
        let error = error_for(&text);
        assert!(
            error.contains("lesson 1") && error.contains("Applies to OpenClaw"),
            "{error}"
        );
    }

    #[test]
    fn help_parser_rejects_a_file_with_no_lessons() {
        assert!(error_for(HEADER).contains("no lessons"));
    }

    #[test]
    fn help_bundled_lesson_file_parses_every_lesson() {
        let doc = parse(LESSONS_MD).unwrap();
        let headings = LESSONS_MD
            .lines()
            .filter(|line| line.starts_with("## Lesson "))
            .count();
        assert!(headings > 0);
        assert_eq!(doc.lessons.len(), headings);
    }

    #[test]
    fn help_bundled_files_hold_no_build_material() {
        assert!(GUIDE_SOUL.starts_with("You are "));
        assert!(!LESSONS_MD.is_empty());
        for text in [LESSONS_MD, GUIDE_SOUL] {
            for banned in ["On the Desk:", "Build notes", "ruling"] {
                assert!(!text.contains(banned), "bundled file holds {banned:?}");
            }
        }
    }
}
