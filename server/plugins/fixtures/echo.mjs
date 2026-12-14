// Prints its arguments joined by '|', so an argument a shell had split would show.
process.stdout.write(process.argv.slice(2).join('|') + '\n')
