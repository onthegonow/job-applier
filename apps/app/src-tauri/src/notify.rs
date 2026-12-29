//! Mac notifications for the few Needs-you items that may interrupt, and what the
//! menu-bar icon shows. The list is the server's (`/editor/actions`); this asks for
//! it as often as the page's own list does. Which items were notified is kept by
//! the server, so a restart never notifies twice.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::json;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_notification::NotificationExt;

use crate::host::post;
use crate::menu::{self, Status};
use crate::window::{self, Now};

/// The page asks for its own list this often.
const EVERY: Duration = Duration::from_secs(10);
/// After a notification, whatever opens within this long arrives together as the next one.
const TOGETHER: Duration = Duration::from_secs(60);

/// One Needs-you item. It holds IDs and no private text.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    key: String,
    kind: String,
    job_id: Option<String>,
    route: String,
    focus: Option<String>,
    tab: Option<String>,
    #[serde(default)]
    unknown: bool,
}

#[derive(Deserialize)]
struct List {
    items: Vec<Item>,
}

/// Why an item may interrupt. Nothing else does.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Reason {
    /// Something may or may not have gone out.
    Unknown,
    Submit,
    Reply,
    /// An interview was requested and the prepared reply waits for a yes or no.
    Interview,
    /// The assistant cannot work while work waits for it.
    Assistant,
    Offer,
    /// A prepared application, with its résumé and letter, waits at its gate.
    Review,
    /// Suggestions or a letter written on their own, outside a prepared application.
    Resume,
    Letter,
    Form,
}

fn reason(item: &Item, work_waits: bool) -> Option<Reason> {
    if item.unknown {
        return Some(Reason::Unknown);
    }
    match item.kind.as_str() {
        "sendUncertain" | "fillInterrupted" | "interviewReplyUncertain" => Some(Reason::Unknown),
        "submit" => Some(Reason::Submit),
        "outreachReply" => Some(Reason::Reply),
        "interviewReply" => Some(Reason::Interview),
        "offer" => Some(Reason::Offer),
        // While this waits, the list names neither of the two documents alone.
        "approval" => Some(Reason::Review),
        "resumeDraft" => Some(Reason::Resume),
        "letterDraft" => Some(Reason::Letter),
        "answers" | "nextPage" => Some(Reason::Form),
        "browserBlocked" if item.route == "/app/forms" => Some(Reason::Form),
        "assistantInstall" | "assistantChoose" | "assistantCheck" | "assistantFix"
        | "assistantThread" | "browserTools" | "browserSignIn"
            if work_waits =>
        {
            Some(Reason::Assistant)
        }
        _ => None,
    }
}

/// The words of a notification. They never name a company, a person or a message.
fn sentence(reason: Reason) -> &'static str {
    match reason {
        Reason::Unknown => "Something may or may not have gone out. Check what happened.",
        Reason::Submit => "An application form is complete. Review and submit.",
        Reason::Reply => "A contact replied on LinkedIn.",
        Reason::Interview => "An interview was requested. Review the reply.",
        Reason::Assistant => "The assistant cannot work, and work is waiting for it.",
        Reason::Offer => "An email brings an offer.",
        Reason::Resume => "Résumé suggestions are ready for your review.",
        Reason::Letter => "A cover letter draft is ready for your review.",
        Reason::Review => "A prepared application waits for your review.",
        Reason::Form => "An application form needs your attention.",
    }
}

#[derive(Debug, PartialEq)]
enum Decision {
    /// Nothing new, or too soon after the last notification.
    Wait,
    /// The window is in front, where the count already shows these. They are settled unshown.
    Quiet(Vec<String>),
    /// One notification for all of these.
    Show(Vec<String>),
}

/// `known` holds the items already settled, `since` the time since the last notification.
fn decide(
    items: &[Item],
    known: &HashSet<String>,
    work_waits: bool,
    focused: bool,
    since: Option<Duration>,
) -> Decision {
    let new: Vec<String> = items
        .iter()
        .filter(|item| reason(item, work_waits).is_some() && !known.contains(&item.key))
        .map(|item| item.key.clone())
        .collect();
    if new.is_empty() {
        Decision::Wait
    } else if focused {
        Decision::Quiet(new)
    } else if since.is_some_and(|since| since < TOGETHER) {
        Decision::Wait
    } else {
        Decision::Show(new)
    }
}

fn text(reasons: &[Reason]) -> String {
    match reasons {
        [one] => sentence(*one).into(),
        many => format!("{} things need you.", many.len()),
    }
}

/// Where an item opens: the screen, the job and the item itself, as the page links to it.
fn link(server: &Url, item: &Item) -> Option<Url> {
    if item.route != "/app" && !item.route.starts_with("/app/") {
        return None;
    }
    let mut url = server.join(&item.route).ok()?;
    let pairs = [("jobId", &item.job_id), ("focus", &item.focus), ("tab", &item.tab)];
    for (name, value) in pairs {
        if let Some(value) = value {
            url.query_pairs_mut().append_pair(name, value);
        }
    }
    Some(url)
}

/// Where a click on each shown notification leads.
type Links = Arc<Mutex<HashMap<i32, Url>>>;

#[derive(Default)]
struct Seen {
    /// Open items the server has settled. Forgotten when they leave the list.
    known: HashSet<String>,
    last: Option<Instant>,
    shown: i32,
}

pub fn watch(app: AppHandle) {
    // A test run has no window, and must not interrupt whoever is using the Mac.
    if crate::no_window() {
        return;
    }
    let links = Links::default();
    let (handle, clicked) = (app.clone(), links.clone());
    let listening = app.notification().on_action(move |action| {
        if action.action_id() != "tap" {
            return;
        }
        let to = action
            .notification()
            .and_then(|shown| clicked.lock().unwrap().remove(&shown.id()));
        let app = handle.clone();
        let _ = handle.run_on_main_thread(move || match to {
            Some(to) => window::open(&app, to),
            None => window::show(&app),
        });
    });
    if let Err(error) = listening {
        eprintln!("clicks on notifications are not reported: {error}");
    }
    tauri::async_runtime::spawn(async move {
        let mut seen = Seen::default();
        loop {
            look(&app, &mut seen, &links).await;
            tokio::time::sleep(EVERY).await;
        }
    });
}

async fn look(app: &AppHandle, seen: &mut Seen, links: &Links) {
    let Now::Ready(server) = window::now(app) else {
        return menu::show(app, None);
    };
    let (Ok(list), Ok(state)) = (
        post(app, &server, "/editor/actions", json!({})).await,
        post(app, &server, "/editor/menu", json!({})).await,
    ) else {
        return menu::show(app, None);
    };
    let Ok(List { items }) = serde_json::from_value(list) else {
        return menu::show(app, None);
    };
    let work_waits = state["waiting"].as_u64().unwrap_or(0) > 0;
    menu::show(
        app,
        Some(Status {
            needs: items.len(),
            working: work_waits || state["working"].as_u64().unwrap_or(0) > 0,
            paused: state["paused"].as_bool().unwrap_or(false),
        }),
    );

    seen.known.retain(|key| items.iter().any(|item| &item.key == key));
    // A release being checked beside someone's work shows its count and stays silent.
    if window::test_position().is_some() {
        return;
    }
    let focused = app
        .get_webview_window("main")
        .is_some_and(|window| window.is_focused().unwrap_or(false));
    let since = seen.last.map(|last| last.elapsed());
    let (keys, shown) = match decide(&items, &seen.known, work_waits, focused, since) {
        Decision::Wait => return,
        Decision::Quiet(keys) => (keys, false),
        Decision::Show(keys) => (keys, true),
    };
    // Settled before anything is shown. If this fails nothing is shown, and the next look asks again.
    let claim = json!({ "keys": keys, "shown": shown });
    let Ok(answer) = post(app, &server, "/editor/notify/claim", claim).await else {
        return;
    };
    seen.known.extend(keys);
    let fresh: Vec<&Item> = items
        .iter()
        .filter(|item| answer["keys"].as_array().is_some_and(|keys| keys.contains(&json!(item.key))))
        .collect();
    if !shown || fresh.is_empty() {
        return;
    }
    let reasons: Vec<Reason> = fresh.iter().filter_map(|item| reason(item, work_waits)).collect();
    seen.shown += 1;
    // The list is in order, so a click on several lands on the most urgent.
    if let Some(to) = link(&server, fresh[0]) {
        links.lock().unwrap().insert(seen.shown, to);
    }
    let sent = app
        .notification()
        .builder()
        .id(seen.shown)
        .title(&app.package_info().name)
        .body(text(&reasons))
        .show();
    match sent {
        Ok(()) => seen.last = Some(Instant::now()),
        Err(error) => eprintln!("could not show a notification: {error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(kind: &str) -> Item {
        Item {
            key: format!("{kind}:1"),
            kind: kind.into(),
            job_id: Some("7".into()),
            route: "/app/forms".into(),
            focus: None,
            tab: None,
            unknown: false,
        }
    }

    fn keys(kinds: &[&str]) -> Vec<String> {
        kinds.iter().map(|kind| format!("{kind}:1")).collect()
    }

    #[test]
    fn only_the_owner_s_set_of_items_may_interrupt() {
        let why = |kind: &str, work_waits| reason(&item(kind), work_waits);
        for (kind, expected) in [
            ("sendUncertain", Reason::Unknown),
            ("fillInterrupted", Reason::Unknown),
            ("submit", Reason::Submit),
            ("outreachReply", Reason::Reply),
            ("interviewReply", Reason::Interview),
            ("interviewReplyUncertain", Reason::Unknown),
            ("approval", Reason::Review),
            ("offer", Reason::Offer),
            ("resumeDraft", Reason::Resume),
            ("letterDraft", Reason::Letter),
            ("answers", Reason::Form),
            ("nextPage", Reason::Form),
            ("browserBlocked", Reason::Form),
        ] {
            assert_eq!(why(kind, false), Some(expected), "{kind}");
        }
        for kind in [
            "downloadBlocked",
            "reviewBlocked",
            "outreachDraft",
            "outreachBlocked",
            "mail",
            "letterPdf",
            "mailTools",
            "mailCheck",
            "somethingNew",
        ] {
            assert_eq!(why(kind, true), None, "{kind}");
        }
        // A broken assistant interrupts only while work waits for it.
        for kind in [
            "assistantInstall",
            "assistantChoose",
            "assistantCheck",
            "assistantFix",
            "assistantThread",
            "browserTools",
            "browserSignIn",
        ] {
            assert_eq!(why(kind, false), None, "{kind}");
            assert_eq!(why(kind, true), Some(Reason::Assistant), "{kind}");
        }
        // Stopped browser work for outreach is not the application form.
        let outreach = Item { route: "/app/outreach".into(), ..item("browserBlocked") };
        assert_eq!(reason(&outreach, true), None);
        // Whatever its kind, an unknown outcome interrupts.
        let unknown = Item { unknown: true, ..item("somethingNew") };
        assert_eq!(reason(&unknown, false), Some(Reason::Unknown));
    }

    #[test]
    fn new_items_arrive_once_and_together_and_never_while_the_window_is_in_front() {
        let items = [item("submit"), item("mail"), item("outreachReply")];
        let mut known = HashSet::new();
        // Several new items make one notification, and the rest of the list makes none.
        let first = decide(&items, &known, false, false, None);
        assert_eq!(first, Decision::Show(keys(&["submit", "outreachReply"])));
        known.extend(keys(&["submit", "outreachReply"]));
        assert_eq!(decide(&items, &known, false, false, Some(TOGETHER)), Decision::Wait);

        // Items that open soon after wait, then arrive as one.
        let more = [item("submit"), item("answers"), item("sendUncertain")];
        let soon = Some(TOGETHER - Duration::from_secs(1));
        assert_eq!(decide(&more, &known, false, false, soon), Decision::Wait);
        assert_eq!(
            decide(&more, &known, false, false, Some(TOGETHER)),
            Decision::Show(keys(&["answers", "sendUncertain"]))
        );

        // In front of the person they are settled without a notification, however long it has been.
        assert_eq!(
            decide(&more, &known, false, true, None),
            Decision::Quiet(keys(&["answers", "sendUncertain"]))
        );
        known.extend(keys(&["answers", "sendUncertain"]));
        assert_eq!(decide(&more, &known, false, false, None), Decision::Wait);
    }

    #[test]
    fn a_notification_names_nothing_private_and_opens_its_item() {
        assert_eq!(text(&[Reason::Reply]), "A contact replied on LinkedIn.");
        assert_eq!(text(&[Reason::Reply, Reason::Submit, Reason::Form]), "3 things need you.");

        let server: Url = "http://127.0.0.1:4567/app".parse().unwrap();
        let to = |item: &Item| link(&server, item).map(String::from);
        let lead = Item {
            route: "/app/outreach".into(),
            focus: Some("lead:a b".into()),
            ..item("outreachReply")
        };
        assert_eq!(
            to(&lead).as_deref(),
            Some("http://127.0.0.1:4567/app/outreach?jobId=7&focus=lead%3Aa+b")
        );
        let mail = Item {
            route: "/app".into(),
            job_id: None,
            tab: Some("emails".into()),
            ..item("mail")
        };
        assert_eq!(to(&mail).as_deref(), Some("http://127.0.0.1:4567/app?tab=emails"));
        let plain = Item { route: "/app".into(), job_id: None, ..item("assistantFix") };
        assert_eq!(to(&plain).as_deref(), Some("http://127.0.0.1:4567/app"));
        // Only the app's own screens.
        for route in ["//example.org/app", "https://example.org/app", "/application"] {
            assert_eq!(to(&Item { route: route.into(), ..item("submit") }), None, "{route}");
        }
    }
}
