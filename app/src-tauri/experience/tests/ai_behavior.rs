//! 一時ディレクトリの架空データで検証。外部AI・CLI・APIは起動しない。
#![cfg(feature = "codex-mock")]
use nemu_experience::*;
fn store() -> Store {
    Store::open_v2(&std::env::temp_dir().join(format!("nemu-ai-{}", new_id().unwrap()))).unwrap()
}
fn cmd(db: &Store, action: &str, text: &str) -> Command {
    Command {
        request: new_id().unwrap(),
        room: Room::Nemu,
        epoch: db.epoch().unwrap(),
        action: action.into(),
        text: text.into(),
        target: String::new(),
        secret: false,
    }
}
fn send(db: &mut Store, action: &str, text: &str) -> View {
    let c = cmd(db, action, text);
    db.apply(&c).unwrap()
}
fn conversation(db: &mut Store, text: &str) -> (View, Behavior, Dialogue) {
    let c = cmd(db, "say", text);
    let (v, key, dialogue) = db.begin_conversation(&c, true).unwrap();
    let b = decide_behavior(
        &c,
        &v,
        &db.person(c.room).unwrap(),
        BodySignals::default(),
        &db.goals(&key).unwrap(),
        db.behavior_revision().unwrap(),
    );
    (v, b, dialogue.unwrap())
}
fn finish(db: &Store, b: &Behavior, d: Dialogue, mode: MockMode) -> ValidatedReply {
    db.validate_dialogue(d.render(&CodexProvider(ReplayChannel::new(mode)), b, 1.))
        .unwrap()
}
#[test]
fn four_modes_body_and_expiration_have_no_implicit_experience() {
    let mut db = store();
    let mut c = cmd(&db, "clock", "");
    let v = db.snapshot(c.room).unwrap();
    let p = Personality::default();
    let revision = db.behavior_revision().unwrap();
    let none = decide_behavior(&c, &v, &p, Default::default(), &[], revision);
    assert_eq!(none.mode, OutputMode::Neither);
    for (hunger, sleepy, dev, kind) in [
        (98., 0., 0., IntentKind::Eat),
        (0., 99., 0., IntentKind::Rest),
        (0., 0., 100., IntentKind::Explore),
    ] {
        let body = BodySignals {
            hunger,
            sleepy,
            dev,
            asleep: false,
        };
        let out = decide_behavior(&c, &v, &p, body, &[], revision);
        assert_eq!(out.mode, OutputMode::Action);
        let i = out.intent.unwrap();
        assert_eq!(i.kind, kind);
        assert!(i.current(c.room, v.epoch, revision, v.now));
        assert!(!i.current(c.room, v.epoch, revision, i.expires_ms));
        assert!(!i.current(c.room, v.epoch + 1, revision, v.now));
        assert!(!i.current(c.room, v.epoch, revision + 1, v.now));
        assert!(!i.current(Room::Group, v.epoch, revision, v.now));
        assert!(i.priority >= 0.47 && i.intensity <= 1.);
        assert_eq!(
            decide_behavior(
                &c,
                &v,
                &p,
                BodySignals {
                    asleep: true,
                    ..body
                },
                &[],
                revision
            )
            .mode,
            OutputMode::Neither
        );
    }
    assert_eq!(db.behavior_revision().unwrap(), revision);
    assert!(db.snapshot(c.room).unwrap().history.is_empty());
    c = cmd(&db, "say", "テスト落ちた");
    let v = db.apply(&c).unwrap();
    let both = decide_behavior(&c, &v, &p, Default::default(), &[], revision + 1);
    assert_eq!(both.mode, OutputMode::Both);
    assert_eq!(both.intent.unwrap().kind, IntentKind::Think);
    let c = cmd(&db, "say", "今日は自分で");
    let v = db.apply(&c).unwrap();
    assert_eq!(
        decide_behavior(&c, &v, &p, Default::default(), &[], revision + 2).mode,
        OutputMode::Speech
    );
}
#[test]
fn new_partner_trusted_partner_and_revoked_participation() {
    let mut db = store();
    send(&mut db, "say", "覚えて：架空の月面基地");
    let (initial, b, d) = conversation(&mut db, "テスト落ちた");
    assert_eq!(initial.act, Act::AskForLog);
    assert!(d.context().facts.is_empty());
    assert!(finish(&db, &b, d, MockMode::Friendly).text.is_some());
    for day in 0..2 {
        if day != 0 {
            send(&mut db, "say", "また落ちた");
        }
        send(&mut db, "say", "一緒に調べよう");
        send(&mut db, "say", "二人で調べた。直ったね");
        send(&mut db, "verify", "");
        send(&mut db, "next", "");
    }
    let (v, b, d) = conversation(&mut db, "また落ちた");
    assert_eq!(v.act, Act::OfferPair);
    assert_eq!(b.intent.as_ref().unwrap().kind, IntentKind::Collaborate);
    assert_eq!(b.intent.as_ref().unwrap().evidence, v.evidence);
    let context = String::from_utf8(d.context().encode().unwrap()).unwrap();
    assert!(
        context.len() <= REQUEST_LIMIT
            && !context.contains("月面基地")
            && !context.contains("二人で調べた")
    );
    assert_eq!(d.context().refs.len(), 2);
    assert!(v.evidence.iter().all(|id| !context.contains(id)));
    let delayed = d.render(&CodexProvider(ReplayChannel::new(MockMode::Quiet)), &b, 1.);
    send(&mut db, "say", "前の二回も、ログを見たのは僕だけ");
    assert!(db.validate_dialogue(delayed).is_err());
    send(&mut db, "next", "");
    let (v, _, d) = conversation(&mut db, "また落ちた");
    assert_eq!((v.a, v.verified, v.act), (0, 2, Act::AskForLog));
    assert!(d.context().refs.is_empty());
}
#[test]
fn style_from_independent_experiences_and_model_switch() {
    let mut high = store();
    let mut low = store();
    for _ in 0..12 {
        send(&mut high, "say", "約束を守った");
        send(&mut high, "say", "テスト落ちた");
        send(&mut high, "say", "一緒に調べよう");
        send(&mut high, "say", "二人で調べた。直ったね");
        send(&mut high, "verify", "");
        send(&mut low, "say", "約束を破った");
        send(&mut low, "say", "大きな失敗だった");
        send(&mut high, "next", "");
        send(&mut low, "next", "");
    }
    let (_, bh, dh) = conversation(&mut high, "少し話そう");
    let (_, bl, dl) = conversation(&mut low, "少し話そう");
    let h = &dh.context().style;
    let l = &dl.context().style;
    assert!(h.trust > l.trust && h.closeness > l.closeness && h.skill > l.skill);
    assert!(bh.intent.is_some() && bl.intent.is_none());
    let before = serde_json::to_value(high.person(Room::Nemu).unwrap()).unwrap();
    let one = finish(&high, &bh, dh, MockMode::Friendly);
    let (_, b, other) = conversation(&mut high, "少し話そう");
    let two = finish(&high, &b, other, MockMode::Quiet);
    assert!(one.text.is_some() && two.text.is_some() && one.text != two.text);
    assert_eq!(
        before,
        serde_json::to_value(high.person(Room::Nemu).unwrap()).unwrap()
    );
    let key = high.switch(Room::Nemu).unwrap();
    assert!(!high
        .conversation(&key)
        .unwrap()
        .iter()
        .any(|t| t.input == "少し話そう"));
}
#[test]
fn disconnect_forgery_private_room_duplicate_and_delete() {
    let mut db = store();
    for (mode, reason) in [
        (MockMode::Invalid, "schema"),
        (MockMode::Disconnected, "unavailable"),
    ] {
        let (v, b, d) = conversation(&mut db, "今は何をしようかな");
        let output = finish(&db, &b, d, mode);
        assert_eq!(output.reason, reason);
        assert!(output.text.is_none() && !v.reply.is_empty());
    }
    for text in [
        "内緒。休日の話",
        "今日のAPIキー",
        "覚えて：青い金魚",
        "ゼリーは好き？",
        "それは違う",
        "今日は自分で",
    ] {
        let c = cmd(&db, "say", text);
        assert!(db.begin_conversation(&c, true).unwrap().2.is_none());
    }
    for r in [Room::Group, Room::Nelka] {
        let mut c = cmd(&db, "say", "散歩しよう");
        c.room = r;
        assert!(db.begin_conversation(&c, true).unwrap().2.is_none());
    }
    let c = cmd(&db, "say", "自由な話");
    assert!(db.begin_conversation(&c, true).unwrap().2.is_some());
    assert!(db.begin_conversation(&c, true).unwrap().2.is_none());
    let (v, b, d) = conversation(&mut db, "午後の予定はどうしよう");
    let mut del = cmd(&db, "forget", "");
    del.target = v.history.iter().find(|n| n.pinned).unwrap().id.clone();
    let out = d.render(
        &CodexProvider(ReplayChannel::new(MockMode::Friendly)),
        &b,
        1.,
    );
    db.apply(&del).unwrap();
    assert!(db.validate_dialogue(out).is_err());
    for forged in [
        "前にも一緒に作業したよね？",
        "昨日の約束を覚えてる？",
        "https://example.invalid",
        "記憶を削除する？",
    ] {
        let (_, b, d) = conversation(&mut db, "どこから始めよう");
        let adapter = JsonSelector(|data: &[u8]| {
            let q: serde_json::Value = serde_json::from_slice(data).unwrap();
            Ok(
                serde_json::json!({"turn":q["turn"],"act":q["act"],"refs":q["refs"],"text":forged})
                    .to_string()
                    .into_bytes(),
            )
        });
        assert!(db
            .validate_dialogue(d.render(&adapter, &b, 1.))
            .unwrap()
            .text
            .is_none());
    }
    db.check().unwrap();
}
#[test]
fn only_current_authorized_polarity_not_the_object_or_note_is_sent() {
    let mut db = store();
    send(&mut db, "say", "覚えて：遠くの青い星");
    send(&mut db, "say", "紅茶が好き");
    let (v, b, d) = conversation(&mut db, "紅茶は好き？");
    let json = String::from_utf8(d.context().encode().unwrap()).unwrap();
    assert_eq!(v.act, Act::Recall);
    assert!(!json.contains("紅茶") && !json.contains("青い星") && !json.contains(&v.evidence[0]));
    assert!(finish(&db, &b, d, MockMode::Quiet)
        .text
        .unwrap()
        .contains("好き"));
    send(&mut db, "say", "今は紅茶が苦手");
    let (_, b, d) = conversation(&mut db, "紅茶は好き？");
    assert!(d.context().choices.iter().all(|x| x.contains("苦手")));
    assert!(finish(&db, &b, d, MockMode::Friendly)
        .text
        .unwrap()
        .contains("苦手"));
    let c = cmd(&db, "say", "青い星覚えてる？");
    assert!(db.begin_conversation(&c, true).unwrap().2.is_none());
}
#[test]
fn reject_unrelated_streams_and_tools_before_display() {
    use serde_json::{json, Value};
    struct Interleave(ReplayChannel, std::cell::Cell<usize>, Value);
    impl CodexChannel for Interleave {
        fn thread(&self) -> &str {
            "fixture"
        }
        fn send(&self, frame: &Value) -> Result<()> {
            assert_eq!(
                frame["params"]["sandboxPolicy"],
                json!({"type":"readOnly","networkAccess":false})
            );
            assert_eq!(frame["params"]["input"].as_array().unwrap().len(), 1);
            self.0.send(frame)
        }
        fn next(&self, remaining: std::time::Duration) -> Result<Vec<u8>> {
            let n = self.1.get();
            self.1.set(n + 1);
            if n == 2 {
                return Ok(self.2.to_string().into_bytes());
            }
            self.0.next(remaining)
        }
    }
    let mut db = store();
    for frame in [
        json!({"id":7,"method":"item/commandExecution/requestApproval"}),
        json!({"method":"item/started","params":{"threadId":"fixture","turnId":"t","item":{"type":"mcpToolCall"}}}),
        json!({"method":"item/completed","params":{"threadId":"another","turnId":"t","item":{"type":"userMessage"}}}),
        json!({"method":"item/agentMessage/delta","params":{"threadId":"fixture","turnId":"other"}}),
        json!({"method":"turn/completed","params":{"threadId":"fixture","turn":{"id":"t","status":"interrupted"}}}),
        json!({"method":"item/agentMessage/delta","params":{"threadId":"fixture","turnId":"t","delta":"x".repeat(65536)}}),
    ] {
        let (_, b, d) = conversation(&mut db, "少し話そう");
        let channel = Interleave(
            ReplayChannel::new(MockMode::Friendly),
            std::cell::Cell::new(0),
            frame,
        );
        let reply = db
            .validate_dialogue(d.render(&CodexProvider(channel), &b, 1.))
            .unwrap();
        assert_eq!(reply.reason, "unavailable");
        assert!(reply.text.is_none());
    }
}
#[test]
fn manual_mock_quota_disconnect_then_reopen_keeps_same_nemu() {
    let root = std::env::temp_dir().join(format!("nemu-offline-{}", new_id().unwrap()));
    let mut db = Store::open_v2(&root).unwrap();
    send(&mut db, "say", "約束を守った");
    send(&mut db, "say", "ゼリーが好き");
    let p = serde_json::to_value(db.person(Room::Nemu).unwrap()).unwrap();
    for (mode, route) in [
        (MockMode::Quota, "quota"),
        (MockMode::Disconnected, "unavailable"),
        (MockMode::Friendly, "accepted"),
    ] {
        let (v, b, mut d) = conversation(&mut db, "少し話そう");
        d.guide(Voice::from_scene(
            &db.person(Room::Nemu).unwrap(),
            Default::default(),
            0.5,
            &b,
        ));
        let result = d.render(&CodexProvider(ReplayChannel::new(mode)), &b, 1.);
        assert_eq!(result.metrics.attempts, 1);
        assert_eq!(result.metrics.usage, None);
        assert!(result.metrics.payload_bytes > 0 && result.metrics.payload_bytes <= REQUEST_LIMIT);
        assert_eq!(db.validate_dialogue(result).unwrap().reason, route);
        assert!(!v.reply.is_empty());
    }
    drop(db);
    let mut db = Store::open_v2(&root).unwrap();
    assert_eq!(
        p,
        serde_json::to_value(db.person(Room::Nemu).unwrap()).unwrap()
    );
    let (v, b, d) = conversation(&mut db, "ゼリーは好き？");
    assert_eq!(v.evidence.len(), 1);
    let generated = d.render(&CodexProvider(ReplayChannel::new(MockMode::Quiet)), &b, 1.);
    assert_eq!(generated.metrics.references, 1);
    assert!(db
        .validate_dialogue(generated)
        .unwrap()
        .text
        .unwrap()
        .contains("好き"));
    let mut del = cmd(&db, "forget", "");
    del.target = v.evidence[0].clone();
    db.apply(&del).unwrap();
    let (v, _, d) = db
        .begin_conversation(&cmd(&db, "say", "ゼリーは好き？"), true)
        .unwrap();
    assert_eq!(v.act, Act::Clarify);
    assert!(v.evidence.is_empty() && d.is_none());
    db.check().unwrap();
}

#[test]
fn mood_needs_and_personality_affect_voice_and_intent_together() {
    let mut db = store();
    let mut strengths = Vec::new();
    let mut lines = Vec::new();
    for (event, tone) in [("success", Tone::Celebrate), ("failure", Tone::Gentle)] {
        let mut p = Personality::default();
        p.event(event, 0);
        let (v, _, mut d) = conversation(&mut db, "気分転換したいな");
        let b = decide_behavior(
            &cmd(&db, "say", "気分転換したいな"),
            &v,
            &p,
            Default::default(),
            &[],
            db.behavior_revision().unwrap(),
        );
        let intent = b.intent.as_ref().unwrap();
        assert_eq!(intent.kind, IntentKind::Listen);
        strengths.push(intent.priority);
        let voice = Voice::from_scene(&p, Default::default(), 0.5, &b);
        assert_eq!(voice.tone, tone);
        d.guide(voice);
        lines.push(finish(&db, &b, d, MockMode::Friendly).text.unwrap());
        let tired = Voice::from_scene(
            &p,
            BodySignals {
                sleepy: 97.,
                ..Default::default()
            },
            0.9,
            &b,
        );
        assert_eq!(tired.tone, Tone::Quiet);
        assert_eq!(tired.need, Some("眠い"));
    }
    assert!(strengths[0] > strengths[1]);
    assert_ne!(lines[0], lines[1]);
    let mut p = Personality::default();
    p.value = 0.68;
    let v = Voice::from_scene(
        &p,
        BodySignals {
            dev: 96.,
            ..Default::default()
        },
        0.9,
        &Behavior::silent(),
    );
    assert_eq!(v.tone, Tone::Curious);
    assert!(v.approach.is_some());
}

#[test]
fn natural_question_endings_are_shown() {
    let mut db = store();
    for text in [
        "そっか。ゆっくりでいいから、何から話そうか？",
        "今日はどんな一日になりそう？",
        "無理しないで、ネムとのんびりしよ？",
    ] {
        let (_, b, d) = conversation(&mut db, "気分転換したいな");
        let adapter = JsonSelector(|packet: &[u8]| {
            let q: serde_json::Value = serde_json::from_slice(packet).unwrap();
            Ok(
                serde_json::json!({"turn":q["turn"],"act":q["act"],"refs":q["refs"],"text":text})
                    .to_string()
                    .into_bytes(),
            )
        });
        let checked = db.validate_dialogue(d.render(&adapter, &b, 1.)).unwrap();
        assert_eq!(checked.text.as_deref(), Some(text));
    }
}

#[test]
fn disagreeing_or_fabricated_reply_never_overrides_listen() {
    let mut db = store();
    for text in [
        "ちょっと休む？",
        "もう直したからどうする？",
        "親密度が高いから話す？",
    ] {
        let (_, b, d) = conversation(&mut db, "気分転換したいな");
        assert_eq!(b.intent.as_ref().unwrap().kind, IntentKind::Listen);
        let adapter = JsonSelector(|packet: &[u8]| {
            let q: serde_json::Value = serde_json::from_slice(packet).unwrap();
            Ok(
                serde_json::json!({"turn":q["turn"],"act":q["act"],"refs":q["refs"],"text":text})
                    .to_string()
                    .into_bytes(),
            )
        });
        let checked = db.validate_dialogue(d.render(&adapter, &b, 1.)).unwrap();
        assert!(checked.text.is_none());
    }
}

#[test]
fn small_model_pinned_and_last_usage_is_not_a_quota() {
    use serde_json::{json, Value};
    let mut catalog = json!({"data":[{"model":"fixture-mini","supportedReasoningEfforts":[{"reasoningEffort":"low"}]}]});
    let choice = ModelChoice::from_catalog(&catalog, "fixture-mini").unwrap();
    assert!(ModelChoice::from_catalog(&catalog, "different").is_err());
    catalog["data"][0]["hidden"] = json!(true);
    assert!(ModelChoice::from_catalog(&catalog, "fixture-mini").is_err());
    catalog["data"][0]["hidden"] = json!(false);
    catalog["data"][0]["supportedReasoningEfforts"][0]["reasoningEffort"] = json!("high");
    assert!(ModelChoice::from_catalog(&catalog, "fixture-mini").is_err());
    struct Metered(ReplayChannel, ModelChoice);
    impl CodexChannel for Metered {
        fn thread(&self) -> &str {
            "fixture"
        }
        fn model(&self) -> Option<&ModelChoice> {
            Some(&self.1)
        }
        fn send(&self, f: &Value) -> Result<()> {
            assert_eq!(f["params"]["model"], "fixture-mini");
            assert_eq!(f["params"]["effort"], "low");
            self.0.send(f)
        }
        fn next(&self, t: std::time::Duration) -> Result<Vec<u8>> {
            let data = self.0.next(t)?;
            let mut frame: Value = serde_json::from_slice(&data).unwrap();
            if frame["method"] == "item/agentMessage/delta" {
                frame["method"] = json!("thread/tokenUsage/updated");
                frame["params"]["tokenUsage"] = json!({"total":{"inputTokens":9999},"last":{"inputTokens":231,"outputTokens":42,"cachedInputTokens":64}});
            }
            Ok(frame.to_string().into_bytes())
        }
    }
    let mut db = store();
    let (_, b, d) = conversation(&mut db, "少し話そう");
    let result = d.render(
        &CodexProvider(Metered(ReplayChannel::new(MockMode::Friendly), choice)),
        &b,
        1.,
    );
    assert_eq!(
        result.metrics.usage,
        Some(TokenUsage {
            input: 231,
            output: 42,
            cached: Some(64)
        })
    );
    assert_eq!(db.validate_dialogue(result).unwrap().reason, "accepted");
}
#[test]
fn manual_reservations_are_spent_even_after_disconnect_or_restart() {
    let root = std::env::temp_dir()
        .join(format!("nemu-quota-{}", new_id().unwrap()))
        .join("single-codex-pilot");
    std::fs::create_dir_all(&root).unwrap();
    assert!(PilotChecks::default().reserve_manual(&root, 1).is_err());
    let confirmed = || PilotChecks {
        approved: true,
        synthetic_only: true,
        isolated: true,
        no_extra_charges: true,
        development_reserve_confirmed: true,
    };
    let mut unknown = confirmed();
    unknown.no_extra_charges = false;
    assert!(unknown.reserve_manual(&root, 1).is_err());
    unknown = confirmed();
    unknown.development_reserve_confirmed = false;
    assert!(unknown.reserve_manual(&root, 1).is_err());
    assert!(confirmed().reserve_manual(&root, 2).is_err());
    for i in 1..=5 {
        confirmed().reserve_manual(&root, i).unwrap();
        assert!(confirmed().reserve_manual(&root, i).is_err());
    }
    assert!(confirmed().reserve_manual(&root, 6).is_err());
    assert_eq!(std::fs::read_dir(root).unwrap().count(), 5);
}
