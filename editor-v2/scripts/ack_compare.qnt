module ack_compare {
  var legacyDisk: Set[int]
  var currentDisk: Set[int]
  var pending: bool
  var committed: bool
  var acknowledged: bool

  action init = all {
    legacyDisk' = Set(), currentDisk' = Set(), pending' = true,
    committed' = false, acknowledged' = false
  }
  // A and B each start with one distinct local edit. A retries until receipt.
  action deliver(op: int): bool = {

    val received = pending and op == 0
    val lost = pending and op == 1
    val writeB = op == 2
    all {
      legacyDisk' = if (received or lost) Set(0) else if (writeB) Set(1) else legacyDisk,
      currentDisk' = if (received or lost) currentDisk.union(Set(0))
        else if (writeB) currentDisk.union(Set(1)) else currentDisk,
      committed' = (committed or received or lost),
      pending' = (pending and not(received)),
      acknowledged' = (acknowledged or received)
    }
  }
  action step = {
    nondet op = 0.to(3).oneOf()
    deliver(op)
  }

  run lostResponseTest = init
    .then(deliver(1))
    .then(all { assert(committed and pending and not(acknowledged) and currentDisk == Set(0)), deliver(2) })
    .then(all { assert(currentDisk == Set(0,1) and pending), deliver(0) })
    .then(all { assert(acknowledged and not(pending) and currentDisk == Set(0,1)), deliver(3) })

  val invariant = all {
    committed implies currentDisk.contains(0),
    acknowledged implies committed,
    pending == not(acknowledged),
    currentDisk.size() <= 2
  }
  val legacyInvariant = acknowledged implies legacyDisk.contains(0)
}
