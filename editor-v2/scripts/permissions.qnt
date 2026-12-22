module permissions {
  var role: str
  var allowed: bool
  var changed: bool
  var previous: str
  var byOwner: bool
  action init = all {
    role' = "editor", previous' = "editor", byOwner' = false,
    allowed' = false, changed' = false
  }
  action step = {
    nondet owner = Set(false,true).oneOf()
    nondet op = Set("edit","editor","viewer","removed").oneOf()
    val grant = owner and op != "edit"
    all {
      role' = if (grant) op else role,
      previous' = role,
      byOwner' = owner,
      allowed' = (role == "editor"),
      changed' = (op == "edit" and role != "removed" and role != "viewer")
    }
  }
  val safety = all {
    changed implies allowed,
    previous != role implies byOwner,
    previous == "removed" and not(byOwner) implies role == "removed"
  }
}
