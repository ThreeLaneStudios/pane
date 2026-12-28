//! Pane Help (#1301): the bundled lesson file and Guide's Soul, compiled into
//! the app, and the parser for the lesson file (`docs/spec/onboarding.md` §6.8).

use std::collections::HashMap;

use serde::Serialize;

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
    /// The screen opened beside the chat for this lesson. Never part of its message.
    pub desk: Desk,
    pub guide_says: String,
    pub try_it: String,
    pub menu_labels: Vec<String>,
    pub templates: Vec<String>,
}

/// What a lesson's `Desk` line can name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Desk {
    /// The lesson list.
    Lessons,
    AllProjects,
    /// The newest project's board, else All Projects.
    ProjectBoard,
    Jobs,
    /// Left as it is.
    Unchanged,
}

impl Desk {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "lessons" => Some(Self::Lessons),
            "all_projects" => Some(Self::AllProjects),
            "project_board" => Some(Self::ProjectBoard),
            "jobs" => Some(Self::Jobs),
            "unchanged" => Some(Self::Unchanged),
            _ => None,
        }
    }
}

/// The field that ends "Guide says", and the label of the line it names.
const TRY_IT: &str = "Try it";

/// The bundled lesson file, parsed.
pub fn bundled() -> Result<HelpDoc, String> {
    parse(LESSONS_MD).map_err(|e| format!("Bundled lesson file: {e}"))
}

impl Lesson {
    /// The chat message that teaches this lesson: the "Guide says" text, then
    /// the "Try it" line as the file writes it.
    pub fn message(&self) -> String {
        format!("{}\n\n**{TRY_IT}:** {}", self.guide_says, self.try_it)
    }
}

/// Reads a lesson file. An error names the header or lesson, and the field.
pub fn parse(text: &str) -> Result<HelpDoc, String> {
    let mut header: Vec<&str> = Vec::new();
    let mut blocks: Vec<(&str, Vec<&str>)> = Vec::new();
    for line in text.lines() {
        if let Some(number) = line.strip_prefix("## Lesson ") {
            blocks.push((number, Vec::new()));
        } else if let Some((_, lines)) = blocks.last_mut() {
            lines.push(line);
        } else {
            header.push(line);
        }
    }

    let mut doc = parse_header(&header)?;
    if blocks.is_empty() {
        return Err("lesson file has no lessons".to_string());
    }
    for (index, (number, lines)) in blocks.iter().enumerate() {
        let expected = index + 1;
        if number.parse() != Ok(expected) {
            return Err(format!(
                "lesson number out of order: found \"{number}\" where {expected} belongs"
            ));
        }
        let lesson = parse_lesson(expected, lines)?;
        if doc.lessons.iter().any(|other| other.id == lesson.id) {
            return Err(format!(
                "lesson {expected}: field \"Id\" repeats \"{}\"",
                lesson.id
            ));
        }
        doc.lessons.push(lesson);
    }
    Ok(doc)
}

/// The values read for one header or lesson, checked against the known names.
struct Fields<'a> {
    place: String,
    known: &'a [&'a str],
    values: HashMap<&'a str, String>,
}

impl<'a> Fields<'a> {
    fn new(place: String, known: &'a [&'a str]) -> Self {
        Fields {
            place,
            known,
            values: HashMap::new(),
        }
    }

    fn add(&mut self, name: &str, value: &str) -> Result<(), String> {
        let place = &self.place;
        let Some(&name) = self.known.iter().find(|known| **known == name) else {
            return Err(format!("{place}: unknown field \"{name}\""));
        };
        if self.values.insert(name, value.trim().to_string()).is_some() {
            return Err(format!("{place}: repeated field \"{name}\""));
        }
        Ok(())
    }

    fn take(&mut self, name: &str) -> Result<String, String> {
        let place = &self.place;
        match self.values.remove(name) {
            None => Err(format!("{place}: missing field \"{name}\"")),
            Some(value) if value.is_empty() => Err(format!("{place}: empty field \"{name}\"")),
            Some(value) => Ok(value),
        }
    }

    /// A comma-separated list that ends with a full stop.
    fn take_list(&mut self, name: &str) -> Result<Vec<String>, String> {
        let value = self.take(name)?;
        let items: Vec<String> = value
            .strip_suffix('.')
            .unwrap_or(&value)
            .split(',')
            .map(|item| item.trim().to_string())
            .collect();
        if items.iter().any(String::is_empty) {
            return Err(format!("{}: empty item in field \"{name}\"", self.place));
        }
        Ok(items)
    }
}

/// `**Name:** value`, with or without the `- ` of a list item.
fn split_field(line: &str) -> Option<(&str, &str)> {
    line.strip_prefix("- ")
        .unwrap_or(line)
        .strip_prefix("**")?
        .split_once(":**")
}

fn parse_header(lines: &[&str]) -> Result<HelpDoc, String> {
    const KNOWN: [&str; 4] = [
        "Session name",
        "Agent name",
        "Agent description",
        "Lesson list page title",
    ];
    let mut fields = Fields::new("header".to_string(), &KNOWN);
    for line in lines.iter().filter(|line| !line.trim().is_empty()) {
        let (name, value) =
            split_field(line).ok_or_else(|| format!("header: unknown line \"{line}\""))?;
        fields.add(name, value)?;
    }
    Ok(HelpDoc {
        session_name: fields.take("Session name")?,
        agent_name: fields.take("Agent name")?,
        agent_description: fields.take("Agent description")?,
        list_title: fields.take("Lesson list page title")?,
        lessons: Vec::new(),
    })
}

fn parse_lesson(number: usize, lines: &[&str]) -> Result<Lesson, String> {
    const GUIDE_SAYS: &str = "Guide says";
    const TEMPLATES: &str = "Templates named";
    const KNOWN: [&str; 9] = [
        "Desk",
        "Id",
        "Title",
        "Subtitle",
        "Applies to OpenClaw",
        GUIDE_SAYS,
        TRY_IT,
        "Menu labels named",
        TEMPLATES,
    ];
    let mut fields = Fields::new(format!("lesson {number}"), &KNOWN);
    // The "Guide says" text while it is being read. "Try it" ends it.
    let mut body: Option<Vec<&str>> = None;
    for &line in lines {
        let field = split_field(line);
        if let Some(text) = body.as_mut() {
            match field {
                Some((TRY_IT, _)) => {
                    fields.add(GUIDE_SAYS, &text.join("\n"))?;
                    body = None;
                }
                // A bold lead-in in a bullet is lesson text. One that starts
                // the line is a field that does not belong here.
                Some((name, _)) if line.starts_with("**") => {
                    return Err(format!(
                        "lesson {number}: unknown field \"{name}\" before \"Try it\" ends \"Guide says\""
                    ));
                }
                _ => {
                    text.push(line);
                    continue;
                }
            }
        }
        if line == "**Guide says**" {
            body = Some(Vec::new());
        } else if let Some((name, value)) = field {
            fields.add(name, value)?;
        } else if !line.trim().is_empty() {
            return Err(format!("lesson {number}: unknown line \"{line}\""));
        }
    }
    if body.is_some() {
        return Err(format!("lesson {number}: missing field \"{TRY_IT}\""));
    }

    let applies_to_openclaw = match fields.take("Applies to OpenClaw")?.as_str() {
        "yes" => true,
        "no" => false,
        other => {
            return Err(format!(
                "lesson {number}: field \"Applies to OpenClaw\" must be yes or no, not \"{other}\""
            ))
        }
    };
    let value = fields.take("Desk")?;
    let desk = Desk::parse(&value).ok_or_else(|| {
        format!(
            "lesson {number}: field \"Desk\" must be lessons, all_projects, project_board, jobs, or unchanged, not \"{value}\""
        )
    })?;
    let templates = if fields.values.contains_key(TEMPLATES) {
        fields.take_list(TEMPLATES)?
    } else {
        Vec::new()
    };
    Ok(Lesson {
        number,
        id: fields.take("Id")?,
        title: fields.take("Title")?,
        subtitle: fields.take("Subtitle")?,
        applies_to_openclaw,
        desk,
        guide_says: fields.take(GUIDE_SAYS)?,
        try_it: fields.take(TRY_IT)?,
        menu_labels: fields.take_list("Menu labels named")?,
        templates,
    })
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
- **Desk:** lessons\n\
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
                desk: Desk::Lessons,
                guide_says:
                    "First line.\n\n- **Bold:** a bullet with “quotes” and it’s apostrophe.".into(),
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
    const FIELDS: [(&str, &str); 7] = [
        ("Id", "- **Id:** one\n"),
        ("Title", "- **Title:** A title\n"),
        ("Subtitle", "- **Subtitle:** A subtitle\n"),
        ("Applies to OpenClaw", "- **Applies to OpenClaw:** yes\n"),
        ("Desk", "- **Desk:** lessons\n"),
        ("Try it", "**Try it:** ask “Hello”\n"),
        (
            "Menu labels named",
            "**Menu labels named:** Home, Save & Test.\n",
        ),
    ];

    #[test]
    fn help_parser_rejects_a_missing_or_empty_lesson_field() {
        let good = format!("{HEADER}{}", lesson(1, "one"));
        for (name, line) in FIELDS {
            let label = &line[..line.find(":**").unwrap() + 3];
            for broken in [
                good.replace(line, ""),
                good.replace(line, &format!("{label}\n")),
            ] {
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
    fn help_parser_accepts_the_five_desk_values_and_no_other() {
        let good = format!("{HEADER}{}", lesson(1, "one"));
        for value in ["lessons", "all_projects", "project_board", "jobs", "unchanged"] {
            let text = good.replace("Desk:** lessons", &format!("Desk:** {value}"));
            assert!(parse(&text).is_ok(), "{value}: {:?}", parse(&text));
        }
        for value in ["Jobs", "board", "all projects", "lessons."] {
            let error = error_for(&good.replace("Desk:** lessons", &format!("Desk:** {value}")));
            assert!(
                error.contains("lesson 1") && error.contains("Desk") && error.contains(value),
                "{error}"
            );
        }
    }

    #[test]
    fn help_bundled_desk_lines_never_reach_a_lesson_message() {
        let values = ["all_projects", "project_board", "unchanged"];
        for value in values {
            assert!(LESSONS_MD.contains(&format!("- **Desk:** {value}")), "{value}");
        }
        for lesson in bundled().unwrap().lessons {
            let message = lesson.message();
            assert!(!message.contains("Desk:"), "lesson {}", lesson.number);
            for value in values {
                assert!(!message.contains(value), "lesson {}: {value}", lesson.number);
            }
        }
    }

    #[test]
    fn help_parser_rejects_missing_or_empty_guide_says() {
        let good = format!("{HEADER}{}", lesson(1, "one"));
        let body = "\nFirst line.\n\n- **Bold:** a bullet with “quotes” and it’s apostrophe.\n";
        for broken in [good.replace("**Guide says**\n", ""), good.replace(body, "")] {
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
            for header in [
                HEADER.replace(line, ""),
                HEADER.replace(line, &format!("{label}\n")),
            ] {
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
            (
                good.replacen("- **Id:**", "- **Colour:** red\n- **Id:**", 1),
                "lesson 1",
            ),
            (
                good.replace("First line.\n", "First line.\n**On the Desk:** a list\n"),
                "lesson 1",
            ),
            (
                good.replace(
                    "\n**Try it:**",
                    "\n**Build notes:** internal\n\n**Try it:**",
                ),
                "lesson 1",
            ),
            (good.clone() + "\n**On the Desk:** a list\n", "lesson 1"),
            (
                good.replacen(
                    "- **Agent name:**",
                    "- **Colour:** red\n- **Agent name:**",
                    1,
                ),
                "header",
            ),
        ] {
            assert_ne!(broken, good);
            let error = error_for(&broken);
            assert!(
                error.contains(place) && error.contains("unknown"),
                "{error}"
            );
        }
    }

    #[test]
    fn help_parser_rejects_a_repeated_field() {
        let text = format!("{HEADER}{}", lesson(1, "one")).replace(
            "- **Title:** A title\n",
            "- **Title:** A title\n- **Title:** Again\n",
        );
        let error = error_for(&text);
        assert!(
            error.contains("lesson 1") && error.contains("Title"),
            "{error}"
        );
    }

    #[test]
    fn help_parser_rejects_a_duplicate_id() {
        let error = error_for(&format!("{HEADER}{}{}", lesson(1, "one"), lesson(2, "one")));
        assert!(
            error.contains("lesson 2") && error.contains("Id"),
            "{error}"
        );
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

    #[test]
    fn help_bundled_reads_the_bundled_file() {
        assert_eq!(bundled().unwrap(), parse(LESSONS_MD).unwrap());
    }

    #[test]
    fn help_lesson_message_is_the_text_then_the_try_it_line_as_the_file_has_it() {
        for lesson in bundled().unwrap().lessons {
            let message = lesson.message();
            let try_it_line = message.lines().last().unwrap();
            assert!(message.starts_with(&lesson.guide_says));
            assert!(LESSONS_MD.lines().any(|line| line == try_it_line), "{try_it_line}");
        }
    }
}
