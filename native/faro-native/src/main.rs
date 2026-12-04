use std::io::{self, BufRead, Write};

use faro_native::ops;
use faro_native::protocol::{Request, Response};

fn main() {
  let stdin = io::stdin();
  let mut stdout = io::stdout().lock();
  for line in stdin.lock().lines() {
    let line = match line {
      Ok(line) => line,
      Err(_) => break,
    };
    if line.trim().is_empty() {
      continue;
    }
    let response = match serde_json::from_str::<Request>(&line) {
      Ok(request) => match ops::handle(&request) {
        Ok(data) => Response::ok(request.id, data),
        Err(error) => Response::err(request.id, error),
      },
      // A line that isn't a request has no id to answer; keeping the stream alive is the point.
      Err(error) => Response::err(serde_json::Value::Null, format!("bad request: {error}")),
    };
    if serde_json::to_writer(&mut stdout, &response).is_err() {
      break;
    }
    if stdout.write_all(b"\n").is_err() || stdout.flush().is_err() {
      break;
    }
  }
}
