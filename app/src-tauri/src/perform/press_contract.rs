use crate::messages::{BodyCommand, BodyEvent, PressStyle};
use serde_json::{json, Value};

fn examples() -> Value {
    serde_json::from_str(include_str!("../../../tests/fixtures/press-messages.json")).unwrap()
}

#[test]
fn serializes_press_commands_for_the_frontend() {
    let press = |id, style, adaptive| BodyCommand::PressAt {
        id,
        x: 120.5,
        y: 64.25,
        style,
        adaptive,
    };
    let commands = json!({
        "withoutIdOrStyle": press(None, None, false),
        "adaptive": press(Some(17), None, true),
        "stretch": press(Some(17), Some(PressStyle::Stretch), false),
        "leap": press(Some(17), Some(PressStyle::Leap), false),
        "release": BodyCommand::Release { id: 17 },
        "cancel": BodyCommand::CancelPress { id: 17 }
    });
    assert_eq!(commands, examples()["commands"]);
}

#[test]
fn reads_contact_completion_and_interruption_from_the_frontend() {
    let examples = examples();
    let event =
        |name: &str| serde_json::from_value::<BodyEvent>(examples["events"][name].clone()).unwrap();
    assert!(matches!(event("contact"), BodyEvent::Touched { id: 17 }));
    for (name, expected) in [("completed", false), ("interrupted", true)] {
        assert!(
            matches!(event(name), BodyEvent::Done { id: 17, interrupted } if interrupted == expected),
            "{name}"
        );
    }
    for (name, value) in examples["invalidEvents"].as_object().unwrap() {
        assert!(
            serde_json::from_value::<BodyEvent>(value.clone()).is_err(),
            "{name}"
        );
    }
}
