module outbox {
  // A bounded editor with up to four edits and one outstanding batch.
  var edits: Set[int]
  var pending: Set[int]
  var flight: Set[int]
  var disk: Set[int]
  var ack: Set[int]
  var connected: bool
  var writable: bool
  var atRevocation: Set[int]

  action init = all {
    edits' = Set(), pending' = Set(), flight' = Set(), disk' = Set(),
    ack' = Set(), connected' = true, writable' = true, atRevocation' = Set()
  }

  action step = {
    nondet choice = 0.to(7).oneOf()
    val added = if (choice == 0 and edits.size() < 4) Set(edits.size()) else Set()
    val start = choice == 1 and connected and flight == Set()
    val commit = choice == 2 and connected and writable
    val response = choice == 3 and connected and flight.subseteq(disk)
    // Crash, timeout or network loss can discard a response after commit.
    val lost = choice == 4 or choice == 5
    all {
      edits' = edits.union(added),
      pending' = if (response) pending.exclude(flight) else pending.union(added),
      flight' = if (start) pending else if (response or lost) Set() else flight,
      disk' = if (commit) disk.union(flight) else disk,
      ack' = if (response) ack.union(flight) else ack,
      connected' = if (choice == 5) false else if (choice == 6) true else connected,
      writable' = (writable and choice != 7),
      atRevocation' = if (writable and choice == 7) disk else atRevocation
    }
  }
  val safety = all {
    edits == pending.union(ack),
    ack.subseteq(disk),
    flight.subseteq(pending),
    pending.intersect(ack) == Set(),
    writable or disk == atRevocation
  }
}
